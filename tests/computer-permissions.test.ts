import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  ComputerDriverError,
  NativeComputerDriver,
} from "../packages/engine/src/computer-driver.ts";
import {
  computerUseCallSchema,
  computerUseCommands,
} from "../packages/contracts/src/computer-use.ts";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ComputerAccess } from "../packages/contracts/src/computer-use.ts";
import type {
  ComputerDriver,
  NativeApplicationProcess,
  NativeComputerRequest,
} from "../packages/engine/src/computer-driver.ts";
import { ComputerUseService } from "../packages/engine/src/computer-use.ts";

function fixture(platform: ComputerDriver["platform"]) {
  const permissions = { screen: false, input: false };
  const calls: NativeComputerRequest[] = [];
  const driver: ComputerDriver = {
    platform,
    async call<T>(request: NativeComputerRequest): Promise<T> {
      calls.push(request);
      if (request.operation === "permissions") return { ...permissions } as T;
      if (request.operation === "list")
        return [
          {
            id: "fixture",
            application: "Test App",
            title: "Test",
            pid: 1,
            bounds: { x: 0, y: 0, width: 200, height: 100 },
          },
        ] as T;
      if (request.operation === "resetPermission") return true as T;
      assert.equal(request.operation, "requestPermission");
      return false as T;
    },
    close() {},
  };
  return {
    permissions,
    calls,
    service: new ComputerUseService(driver, () => {}),
  };
}

function requestWindow(service: ComputerUseService, access: ComputerAccess) {
  const admission = service.call(
    {
      runId: randomUUID(),
      alive: () => true,
      allowControl: access === "control",
    },
    { operation: "open", application: "Test App", access },
  );
  void admission.catch(() => {});
  return admission;
}

test("app launch and exit use one confirmation each, and only the original instance can be managed", async (t) => {
  const app = {
    id: "fixture.app",
    name: "Test App",
    path: "/Applications/Test App.app",
    version: "2.1",
    resolution: "fixture",
  };
  const initial: NativeApplicationProcess = {
    pid: 42,
    instance: "started-at-1",
  };
  let live: NativeApplicationProcess | undefined;
  let registered = false;
  const calls: NativeComputerRequest[] = [];
  const driver: ComputerDriver = {
    platform: "darwin",
    async call<T>(request: NativeComputerRequest): Promise<T> {
      calls.push(request);
      switch (request.operation) {
        case "find":
          return [{ ...app, running: !!live }] as T;
        case "launch":
          assert.equal(request.resolution, app.resolution);
          assert.equal(request.path, app.path);
          live = initial;
          return { launched: true, disposition: "started", process: live } as T;
        case "applicationState": {
          if (live && !registered) {
            registered = true;
            assert.deepEqual(request.process, initial);
            return { running: false, windowReady: false } as T;
          }
          const running =
            !!live &&
            (!request.process || request.process.instance === live.instance);
          return {
            running,
            windowReady: running,
            ...(running ? { process: live } : {}),
          } as T;
        }
        case "stopApplication":
          assert.deepEqual(request.process, live);
          live = undefined;
          return { requested: true, running: false, windowReady: false } as T;
        case "permissions":
          return { screen: true, input: true } as T;
        case "list":
          assert.deepEqual(request.process, initial);
          assert.equal(request.applicationId, app.id);
          assert.equal(request.path, app.path);
          return [
            {
              id: "window",
              pid: initial.pid,
              instance: initial.instance,
              application: app.name,
              title: "Document",
              bounds: { x: 0, y: 0, width: 400, height: 300 },
            },
          ] as T;
        default:
          throw new Error("Unexpected native operation: " + request.operation);
      }
    },
    close() {},
  };
  const service = new ComputerUseService(driver, () => {});
  t.after(() => service.close());
  const owner = {
    runId: randomUUID(),
    applicationScope: "conversation:a",
    alive: () => true,
    allowControl: true,
  };
  const followUp = { ...owner, runId: randomUUID() };
  const other = {
    ...owner,
    runId: randomUUID(),
    applicationScope: "conversation:b",
  };
  const confirm = async (
    action: "launch" | "stop" | "allow",
    runId: string,
  ) => {
    await new Promise((resolve) => setImmediate(resolve));
    const session = service.view().session!;
    assert.equal(session.state, action === "allow" ? "confirm" : action);
    await service.control({
      type: "computer.session.control",
      action,
      runId,
      sessionId: session.id,
      revision: session.revision,
    });
  };
  const found = await service.call(owner, {
    operation: "find",
    application: app.name,
  });
  assert.deepEqual(found.value.apps, [
    {
      id: app.id,
      name: app.name,
      path: app.path,
      version: app.version,
      running: false,
    },
  ]);
  assert.equal(found.value.installed, true);
  const start = service.call(owner, {
    operation: "startApplication",
    application: app.name,
  });
  assert.equal(
    calls.some(({ operation }) => operation === "launch"),
    false,
  );
  await confirm("launch", owner.runId);
  const result = (await start).value;
  assert.equal(result.managed, true);
  assert.equal(result.windowReady, true);
  const applicationRunId = result.applicationRunId as string;
  assert.ok(
    calls.every(
      ({ operation }) =>
        operation !== "permissions" && operation !== "requestPermission",
    ),
  );
  assert.equal(service.view().session, null);

  await assert.rejects(
    service.call(other, { operation: "applicationStatus", applicationRunId }),
    /不属于当前对话/,
  );
  const rediscovered = (
    await service.call(followUp, { operation: "find", application: app.id })
  ).value;
  assert.deepEqual(rediscovered.applicationRuns, [
    { id: app.id, applicationRunId, managed: true },
  ]);
  const reused = (
    await service.call(followUp, {
      operation: "startApplication",
      application: app.id,
    })
  ).value;
  assert.equal(reused.disposition, "reused");
  assert.equal(reused.managed, false);
  assert.equal(
    calls.filter(({ operation }) => operation === "launch").length,
    1,
  );
  await assert.rejects(
    service.call(followUp, {
      operation: "stopApplication",
      applicationRunId: reused.applicationRunId,
    }),
    /已在运行/,
  );
  await assert.rejects(
    service.call(
      { ...followUp, allowControl: false },
      { operation: "stopApplication", applicationRunId },
    ),
    /只允许查看/,
  );

  const open = service.call(followUp, {
    operation: "open",
    applicationRunId,
    access: "observe",
  });
  await confirm("allow", followUp.runId);
  const attached = (await open).value;
  assert.equal(attached.applicationRunId, applicationRunId);
  await service.call(followUp, {
    operation: "close",
    sessionId: attached.sessionId,
  });
  assert.equal(live, initial);

  const stop = service.call(followUp, {
    operation: "stopApplication",
    applicationRunId,
  });
  assert.equal(
    calls.some(({ operation }) => operation === "stopApplication"),
    false,
  );
  await confirm("stop", followUp.runId);
  assert.equal((await stop).value.stopped, true);
  live = { pid: initial.pid, instance: "started-at-2" };
  assert.equal(
    (
      await service.call(followUp, {
        operation: "stopApplication",
        applicationRunId,
      })
    ).value.stopped,
    true,
  );
  assert.equal(
    calls.filter(({ operation }) => operation === "stopApplication").length,
    1,
  );
  assert.equal(live.instance, "started-at-2");
});

test("settings and the task card have one scoped macOS permission action", () => {
  const action = { type: "computer.permissions.request", permission: "screen" };
  const accepts = (x: unknown) =>
    computerUseCommands.some((c) => c.safeParse(x).success);
  assert.equal(accepts(action), true);
  assert.equal(accepts({ ...action, retry: true }), false);
  assert.equal(accepts({ ...action, bundle: "other.app" }), false);
  assert.equal(accepts({ ...action, permission: "microphone" }), false);
});

test("each intentional Enable cleans just that item once and asks, with no history or second click", async (t) => {
  for (const p of ["input", "screen"] as const) {
    const { service, calls, permissions } = fixture("darwin");
    t.after(() => service.close());
    const other = p === "screen" ? "input" : "screen";
    permissions[other] = true;
    await service.refresh();
    assert.deepEqual(calls, [{ operation: "permissions" }]);
    const flow = [
      { operation: "resetPermission", permission: p },
      { operation: "requestPermission", permission: p },
    ];
    const requests = () => calls.filter((c) => c.operation !== "permissions");
    const first = service.requestPermission(p);
    assert.equal(service.view().askingPermission, p);
    await Promise.all([
      first,
      service.requestPermission(p),
      service.requestPermission(other),
    ]);
    assert.equal(service.view().askingPermission, undefined);
    assert.deepEqual(requests(), flow);
    assert.equal(service.view().permissions[other], "granted");
    await service.refresh();
    assert.deepEqual(requests(), flow);
    await service.requestPermission(p);
    assert.deepEqual(requests(), [...flow, ...flow]);
    assert.equal(service.view().session, null);
    permissions[p] = true;
    await service.refresh();
    await service.requestPermission(p);
    assert.deepEqual(requests(), [...flow, ...flow]);
  }
});

test("while a system prompt is open, focus checks and repeated clicks cannot queue another reset", async (t) => {
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const calls: string[] = [];
  let granted = false;
  const service = new ComputerUseService(
    {
      platform: "darwin",
      async call<T>(request: NativeComputerRequest): Promise<T> {
        calls.push(request.operation);
        if (request.operation === "permissions")
          return { screen: granted, input: false } as T;
        if (request.operation === "resetPermission") return false as T;
        assert.equal(request.operation, "requestPermission");
        waiting.resolve();
        await release.promise;
        granted = true;
        return true as T;
      },
      close() {},
    },
    () => {},
  );
  t.after(() => service.close());
  const prompt = service.requestPermission("screen");
  await waiting.promise;
  await Promise.all([
    service.refresh(),
    service.refresh(),
    service.requestPermission("input"),
  ]);
  assert.deepEqual(calls, [
    "permissions",
    "resetPermission",
    "requestPermission",
  ]);
  release.resolve();
  await prompt;
  assert.equal(service.view().permissions.screen, "granted");
  assert.deepEqual(calls, [
    "permissions",
    "resetPermission",
    "requestPermission",
    "permissions",
  ]);
});

test("an unavailable reset still allows a fresh request and never retries by itself", async (t) => {
  const calls: string[] = [];
  let granted = false;
  const service = new ComputerUseService(
    {
      platform: "darwin",
      async call<T>(request: NativeComputerRequest): Promise<T> {
        calls.push(request.operation);
        if (request.operation === "permissions")
          return { screen: true, input: granted } as T;
        return false as T;
      },
      close() {},
    },
    () => {},
  );
  t.after(() => service.close());
  await assert.rejects(
    service.requestPermission("input"),
    /系统设置.*辅助功能/,
  );
  granted = true;
  await service.refresh();
  assert.equal(service.view().permissions.input, "granted");
  assert.deepEqual(
    calls.filter((c) => c !== "permissions"),
    ["resetPermission", "requestPermission"],
  );
});
test("a grant received since the last check, a lock, and Windows never trigger a reset", async (t) => {
  const { service, calls, permissions } = fixture("darwin");
  t.after(() => service.close());
  await service.refresh();
  permissions.input = true;
  await service.requestPermission("input");
  assert.equal(service.view().permissions.input, "granted");
  assert.ok(calls.every((c) => c.operation === "permissions"));
  await service.setScreenLocked(true);
  await assert.rejects(service.requestPermission("screen"), /解锁/);
  assert.ok(calls.every((c) => c.operation === "permissions"));
  const win = fixture("win32");
  t.after(() => win.service.close());
  await assert.rejects(win.service.requestPermission("screen"));
  assert.deepEqual(win.calls, []);
});

test("locking while an explicit reset is in progress cancels the following prompt", async (t) => {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const calls: string[] = [];
  const service = new ComputerUseService(
    {
      platform: "darwin",
      async call<T>(request: NativeComputerRequest): Promise<T> {
        calls.push(request.operation);
        if (request.operation === "permissions")
          return { screen: false, input: false } as T;
        assert.equal(request.operation, "resetPermission");
        started.resolve();
        await finish.promise;
        return true as T;
      },
      close() {},
    },
    () => {},
  );
  t.after(() => service.close());
  const enable = service.requestPermission("input");
  await started.promise;
  await service.setScreenLocked(true);
  finish.resolve();
  await enable;
  assert.equal(service.view().askingPermission, undefined);
  assert.deepEqual(calls, ["permissions", "resetPermission"]);
});

test("automatic task prompts never reset, an explicit card action can reopen the request", async (t) => {
  const { service, calls, permissions } = fixture("darwin");
  t.after(() => service.close());
  void requestWindow(service, "observe");
  await service.refresh();
  await service.refresh();
  await service.requestPermission("screen");
  await service.refresh();
  assert.deepEqual(
    calls.filter((c) => c.operation !== "permissions"),
    [
      { operation: "requestPermission", permission: "screen" },
      { operation: "resetPermission", permission: "screen" },
      { operation: "requestPermission", permission: "screen" },
    ],
  );
  permissions.screen = true;
  await service.refresh();
  assert.equal(service.view().session?.state, "confirm");
});

test("protected targets stop before requesting permissions, and missing session IDs get actionable guidance", async (t) => {
  const { service, calls } = fixture("darwin");
  t.after(() => service.close());
  const owner = { runId: randomUUID(), alive: () => true, allowControl: true };
  for (const application of [
    "selfme",
    "SelfMe Dev",
    "ai.selfme.desktop",
    "ai.selfme.desktop.dev",
    "/Applications/SelfMe.app",
    "C:\\Apps\\SelfMe.exe",
  ]) {
    for (const operation of ["open", "find", "startApplication"])
      await assert.rejects(
        service.call(owner, { operation, application, access: "control" }),
        /无法操作自己的窗口/,
      );
  }
  await assert.rejects(
    service.call(owner, {
      operation: "act",
      observationId: randomUUID(),
      action: { kind: "move", point: { x: 0.4, y: 0.3 } },
    }),
    /缺少 sessionId/,
  );
  assert.deepEqual(calls, []);
});

test("macOS requests only screen recording when a task needs to view a window", async (t) => {
  const { permissions, calls, service } = fixture("darwin");
  t.after(() => service.close());
  await service.refresh();
  assert.deepEqual(calls, [{ operation: "permissions" }]);

  void requestWindow(service, "observe");
  await service.refresh();
  assert.equal(service.view().session?.state, "permission");
  assert.equal(service.view().permissions.screen, "required");
  await service.refresh();
  assert.deepEqual(
    calls.filter(({ operation }) => operation === "requestPermission"),
    [{ operation: "requestPermission", permission: "screen" }],
  );

  permissions.screen = true;
  await service.refresh();
  assert.equal(service.view().session?.state, "confirm");
  assert.equal(service.view().permissions.input, "required");
  assert.deepEqual(
    calls.filter(({ operation }) => operation === "requestPermission"),
    [{ operation: "requestPermission", permission: "screen" }],
  );
});

test("macOS requests Accessibility after screen recording for a control task", async (t) => {
  const { permissions, calls, service } = fixture("darwin");
  t.after(() => service.close());
  void requestWindow(service, "control");
  await service.refresh();
  assert.equal(calls.at(-1)?.operation, "requestPermission");
  assert.equal(service.view().session?.state, "permission");

  permissions.screen = true;
  await service.refresh();
  await service.refresh();
  assert.deepEqual(
    calls.filter(({ operation }) => operation === "requestPermission"),
    [
      { operation: "requestPermission", permission: "screen" },
      { operation: "requestPermission", permission: "input" },
    ],
  );
  assert.equal(service.view().session?.state, "permission");

  permissions.input = true;
  await service.refresh();
  assert.equal(service.view().session?.state, "confirm");
  assert.equal(calls.at(-1)?.operation, "list");
});

test("Windows capability checks do not invoke macOS authorization", async () => {
  const { calls, service } = fixture("win32");
  await service.refresh();
  assert.equal(service.view().permissions.input, "unavailable");
  await assert.rejects(requestWindow(service, "control"), /Windows/);
  assert.ok(calls.every(({ operation }) => operation === "permissions"));
});

test("unlock refreshes permissions without applying a check from before the lock", async (t) => {
  let finishOldCheck: (() => void) | undefined;
  let finishNewCheck: (() => void) | undefined;
  let checks = 0;
  const driver: ComputerDriver = {
    platform: "win32",
    async call<T>(request: NativeComputerRequest): Promise<T> {
      assert.equal(request.operation, "permissions");
      if (++checks === 1) {
        await new Promise<void>((resolve) => {
          finishOldCheck = resolve;
        });
        return { screen: false, input: false } as T;
      }
      await new Promise<void>((resolve) => {
        finishNewCheck = resolve;
      });
      return { screen: true, input: true } as T;
    },
    close() {},
  };
  const seen: string[] = [];
  const service = new ComputerUseService(driver, () =>
    seen.push(service.view().permissions.screen),
  );
  t.after(() => service.close());
  const old = service.refresh();
  await service.setScreenLocked(true);
  await service.refresh();
  assert.equal(checks, 1);
  await service.setScreenLocked(false);
  finishOldCheck!();
  await old;
  const latest = service.refresh();
  assert.equal(checks, 2);
  finishNewCheck!();
  await latest;
  assert.equal(service.view().permissions.screen, "granted");
  assert.ok(!seen.includes("unavailable"));
});

test("a delayed macOS grant updates settings without another request or reset", async (t) => {
  const { service, permissions, calls } = fixture("darwin");
  t.after(() => service.close());
  await service.requestPermission("screen");
  assert.equal(service.view().permissions.screen, "required");
  permissions.screen = true;
  await delay(700);
  assert.equal(service.view().permissions.screen, "granted");
  assert.equal(service.view().askingPermission, undefined);
  assert.deepEqual(
    calls.filter((c) => c.operation !== "permissions").map((c) => c.operation),
    ["resetPermission", "requestPermission"],
  );
});

test(
  "Mac permission requests refresh both helpers without losing application launch tickets",
  { skip: process.platform === "win32" },
  async (t) => {
    const directory = await mkdtemp(path.join(tmpdir(), "selfme-probe-"));
    const executable = path.join(directory, "helper");
    const driver = new NativeComputerDriver("darwin", executable);
    t.after(async () => {
      driver.close();
      await rm(directory, { recursive: true, force: true });
    });
    await writeFile(
      executable,
      `#!/usr/bin/env node
const lines=require("node:readline").createInterface({input:process.stdin});
let ticket;
lines.on("line", message=>{
  const input=JSON.parse(message);
  if(input.operation==="find") ticket="app";
  console.log(JSON.stringify({id:input.id,ok:true,value:{pid:process.pid,screen:false,ticket}}));
});`,
      { mode: 0o700 },
    );
    const probe = () =>
      driver.call<{ pid: number }>({ operation: "permissions" });
    const first = await probe();
    const app = await driver.call<{ pid: number }>({
      operation: "find",
      application: "App",
    });
    const reset = await driver.call<{ pid: number }>({
      operation: "resetPermission",
      permission: "screen",
    });
    const request = await driver.call<{ pid: number }>({
      operation: "requestPermission",
      permission: "screen",
    });
    const last = await probe();
    assert.equal(
      new Set([first.pid, reset.pid, request.pid, last.pid]).size,
      4,
    );
    const inputReset = await driver.call<{ pid: number }>({
      operation: "resetPermission",
      permission: "input",
    });
    const inputRequest = await driver.call<{ pid: number }>({
      operation: "requestPermission",
      permission: "input",
    });
    const afterInput = await probe();
    assert.equal(
      new Set([last.pid, inputReset.pid, inputRequest.pid, afterInput.pid])
        .size,
      4,
    );
    const launched = await driver.call<{ pid: number; ticket: string }>({
      operation: "launch",
      applicationId: "app",
    });
    assert.equal(launched.pid, app.pid);
    assert.equal(launched.ticket, "app");
  },
);

test("a duration belongs only to hover and is bounded", () => {
  const move = {
    operation: "act",
    sessionId: randomUUID(),
    observationId: randomUUID(),
  };
  for (const [kind, durationMs, expected] of [
    ["move", 300000, true],
    ["click", 300000, false],
    ["move", 600001, false],
    ["move", 0, false],
  ] as const)
    assert.equal(
      computerUseCallSchema.safeParse({
        ...move,
        action: { kind, durationMs, ref: "control-1" },
      }).success,
      expected,
    );
});

test("choosing a dedicated page grants no window, launches no app and requests no system permissions", async (t) => {
  for (const granted of [false, true]) {
    const { service, permissions, calls } = fixture("darwin");
    t.after(() => service.close());
    permissions.input = permissions.screen = granted;
    const owner = {
      runId: randomUUID(),
      alive: () => true,
      allowControl: true,
      canOpenBrowserWindow: (q: string) => q === "Chrome",
    };
    const admission = service.call(owner, {
      operation: "open",
      application: "Chrome",
      access: "control",
      launch: true,
    });
    await delay(0);
    const session = service.view().session!;
    assert.equal(session.browserAlternative, true);
    assert.equal(session.state, granted ? "confirm" : "permission");
    const command = {
      type: "computer.session.control",
      action: "browser",
      sessionId: session.id,
      runId: owner.runId,
      revision: session.revision,
    } as const;
    await service.control(command);
    const result = (await admission).value;
    assert.equal(result.windowTool, "selfme_browser");
    assert.equal(result.display, "window");
    assert.equal(result.desktopAccess, false);
    assert.equal(result.sessionId, undefined);
    assert.equal(service.view().session, null);
    assert.ok(
      calls.every((c) => ["permissions", "list"].includes(c.operation)),
    );
    await assert.rejects(service.control(command), /状态已经变化/);
  }
});

test("an explicit browser title or observation cannot be silently moved to a separate page", async (t) => {
  for (const args of [
    { access: "control", window: "My work" },
    { access: "observe" },
  ] as const) {
    const { service, permissions } = fixture("darwin");
    t.after(() => service.close());
    permissions.input = permissions.screen = true;
    const owner = {
      runId: randomUUID(),
      alive: () => true,
      allowControl: true,
      canOpenBrowserWindow: () => true,
    };
    const admission = service.call(owner, {
      operation: "open",
      application: "Chrome",
      ...args,
    });
    await delay(0);
    const session = service.view().session!;
    assert.equal(session.browserAlternative, undefined);
    await assert.rejects(
      service.control({
        type: "computer.session.control",
        action: "browser",
        sessionId: session.id,
        runId: owner.runId,
        revision: session.revision,
      }),
      /独立窗口暂不可用/,
    );
    service.endRun(owner.runId);
    await assert.rejects(admission);
  }
});

for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      ": foreground changes invalidate old actions and user input stops repeat before click two",
    async (t) => {
      const window = {
        id: "chosen",
        pid: 22,
        instance: "process",
        application: "Test",
        title: "Window",
        bounds: { x: 0, y: 0, width: 500, height: 300 },
      };
      let focused = true,
        actions = 0,
        unstable = false;
      const service = new ComputerUseService(
        {
          platform,
          close() {},
          async call<T>(request: NativeComputerRequest) {
            switch (request.operation) {
              case "permissions":
                return { screen: true, input: true } as T;
              case "list":
                return [window] as T;
              case "focus":
                return { focused } as T;
              case "observe":
                if (unstable)
                  throw new ComputerDriverError(
                    "window_unstable",
                    "target unstable",
                  );
                return {
                  window,
                  elements: [
                    {
                      path: [0],
                      name: "Apply",
                      role: "button",
                      press: true,
                      bounds: { x: 40, y: 40, width: 80, height: 30 },
                    },
                  ],
                } as T;
              case "state":
                return {
                  focused,
                  pointerVisible: true,
                  userIntervened: request.inputStamp === "after-click",
                } as T;
              case "act":
                actions++;
                return {
                  point: { x: 80, y: 55 },
                  inputStamp: "after-click",
                } as T;
              default:
                throw Error(request.operation);
            }
          },
        },
        () => {},
      );
      t.after(() => service.close());
      const owner = {
        runId: randomUUID(),
        allowControl: true,
        alive: () => true,
      };
      const pending = service.call(owner, {
        operation: "open",
        application: "Test",
        access: "control",
      });
      await delay(0);
      const session = () => service.view().session!;
      const command = (action: "allow" | "resume") =>
        service.control({
          type: "computer.session.control",
          action,
          runId: owner.runId,
          sessionId: session().id,
          revision: session().revision,
        });
      await command("allow");
      const { sessionId } = (await pending).value;
      const observe = () =>
        service.call(owner, {
          operation: "observe",
          sessionId,
          screenshot: false,
        });
      const first = (await observe()).value;
      assert.equal(
        (
          await service.call(owner, {
            operation: "open",
            application: "Test",
            access: "control",
            launch: true,
          })
        ).value.sessionId,
        sessionId,
      );
      if (platform === "win32") {
        focused = false;
        await delay(360);
        assert.equal(session().state, "resuming");
        const stale = service.call(owner, {
          operation: "act",
          sessionId,
          observationId: first.observationId,
          action: { kind: "click", ref: "control-1" },
        });
        await delay(30);
        assert.equal(actions, 0);
        focused = true;
        assert.equal((await stale).value.performed, false);
        assert.equal(actions, 0);
      }
      unstable = true;
      const failed = observe();
      await delay(20);
      assert.equal(session().state, "paused");
      assert.match(session().reason!, /窗口稳定/);
      unstable = false;
      await command("resume");
      assert.equal((await failed).value.observeAgain, true);
      const { observationId } = (await observe()).value;
      await assert.rejects(
        service.call(owner, {
          operation: "repeat",
          sessionId,
          observationId,
          repeat: { refs: ["control-1"], count: 3, intervalMs: 800 },
        }),
        { code: "work_stopped" },
      );
      assert.equal(actions, 1);
      assert.equal(session().state, "handoff");
    },
  );
  test(
    platform +
      ": sustained hover can recover without replay and stops on effective takeover",
    async (t) => {
      let moves = 0,
        samples = 0,
        atTarget = true,
        focused = true,
        userIntervened = false;
      const win = {
        id: "selected",
        application: "Test",
        title: "Document",
        pid: 23,
        instance: "first",
        bounds: { x: 0, y: 0, width: 480, height: 240 },
      };
      const owner = {
        runId: randomUUID(),
        scopeKey: "one",
        alive: () => true,
        allowControl: true,
      };
      const driver: ComputerDriver = {
        platform,
        close() {},
        async call<T>(request: NativeComputerRequest) {
          switch (request.operation) {
            case "permissions":
              return { screen: true, input: true } as T;
            case "list":
              return [win] as T;
            case "focus":
              return { focused: true } as T;
            case "observe":
              return { window: { ...win }, elements: [] } as T;
            case "act":
              moves++;
              return { point: { x: 240, y: 120 } } as T;
            case "state":
              if (request.trackPointer) samples++;
              return {
                focused,
                userIntervened,
                pointerAtTarget: atTarget,
                pointerVisible: true,
              } as T;
            default:
              throw Error(request.operation);
          }
        },
      };
      const service = new ComputerUseService(driver, () => {});
      t.after(() => service.close());
      const admission = service.call(owner, {
        operation: "open",
        application: "Test",
        access: "control",
      });
      await delay(0);
      const session = service.view().session!;
      await service.control({
        type: "computer.session.control",
        action: "allow",
        revision: session.revision,
        sessionId: session.id,
        runId: owner.runId,
      });
      await admission;
      const hover = async (durationMs: number) => {
        const { observationId } = (
          await service.call(owner, {
            operation: "observe",
            sessionId: session.id,
            screenshot: false,
          })
        ).value;
        return service.call(owner, {
          operation: "act",
          sessionId: session.id,
          observationId,
          action: { kind: "move", point: { x: 0.5, y: 0.5 }, durationMs },
        });
      };
      const start = performance.now();
      const result = await hover(105);
      assert.ok(performance.now() - start >= 105);
      assert.deepEqual(result.value.hover, {
        durationMs: 105,
        elapsedMs: 105,
        completed: true,
      });
      assert.equal(service.view().session?.hoverUntil, undefined);
      assert.equal(moves, 1);
      assert.ok(samples >= 2);
      const returnToTarget = hover(490);
      await delay(155);
      atTarget = false;
      await delay(320);
      assert.equal(service.view().session?.state, "active");
      assert.equal(service.view().session?.hoverUntil, undefined);
      assert.match(service.view().session!.reason!, /回到目标/);
      assert.equal(service.view().pointer, null);
      focused = false;
      await delay(300);
      assert.match(service.view().session!.reason!, /回到目标窗口/);
      focused = true;
      atTarget = true;
      const back = performance.now();
      assert.deepEqual((await returnToTarget).value.hover, {
        durationMs: 490,
        elapsedMs: 490,
        completed: true,
        restarts: 1,
      });
      assert.ok(performance.now() - back >= 490);
      assert.equal(moves, 2);
      assert.equal(service.view().session?.reason, undefined);
      const long = hover(300000);
      await delay(140);
      assert.ok(service.view().session?.hoverUntil);
      userIntervened = true;
      await assert.rejects(long, {
        code: "work_stopped",
        message: "你正在操作目标窗口，电脑操作已暂停。",
      });
      userIntervened = false;
      assert.equal(service.view().session?.state, "handoff");
      assert.equal(service.view().session?.hoverUntil, undefined);
      assert.equal(service.view().pointer, null);
      assert.equal(moves, 3);
      service.preparePause(owner.runId, "pause", true);
      owner.alive = () => false;
      service.reconcile();
      service.armResume(owner.runId, "one");
      const observe = {
        operation: "observe",
        sessionId: session.id,
        screenshot: false,
      };
      await assert.rejects(
        service.call(
          { ...owner, alive: () => true, scopeKey: "wrong" },
          observe,
        ),
      );
      await assert.rejects(
        service.call(
          { ...owner, alive: () => true },
          { ...observe, application: "Other" },
        ),
      );
      assert.equal(service.view().session, null);
      const next = { ...owner, alive: () => true };
      const rebound = await service.call(next, observe);
      assert.equal(rebound.value.resumed, true);
      assert.notEqual(rebound.value.sessionId, session.id);
      assert.deepEqual(rebound.value.lastHover, {
        durationMs: 300000,
        elapsedMs: 0,
        completed: false,
      });
      assert.equal(moves, 3);
      atTarget = true;
      const nextId = rebound.value.sessionId;
      const active = service.call(next, {
        operation: "act",
        sessionId: nextId,
        observationId: rebound.value.observationId,
        action: { kind: "move", point: { x: 0.5, y: 0.5 }, durationMs: 300000 },
      });
      await delay(135);
      service.endRun(next.runId);
      await assert.rejects(active, { code: "work_stopped" });
      assert.equal(service.view().session, null);
      assert.equal(moves, 4);
    },
  );
}

for (const platform of ["darwin", "win32"] as const) {
  test(
    platform +
      ": a display reservation is independent of client permission and blocks input until the owner releases it",
    async (t) => {
      const calls: string[] = [];
      const service = new ComputerUseService(
        {
          platform,
          async call<T>(req: NativeComputerRequest) {
            calls.push(req.operation);
            return { screen: true, input: true } as T;
          },
          close() {},
        },
        () => {},
      );
      t.after(() => service.close());
      const id = randomUUID(),
        other = randomUUID();
      assert.equal(service.reserveDisplay(id).ok, true);
      assert.equal(service.reserveDisplay(id).ok, false);
      service.releaseDisplay(other);
      assert.equal(service.reserveDisplay(other).ok, false);
      assert.deepEqual(calls, []);
      await service.refresh();
      await assert.rejects(
        service.call(
          { runId: other, alive: () => true, allowControl: true },
          { operation: "open", application: "Viewer", access: "control" },
        ),
        { code: "busy" },
      );
      assert.deepEqual(calls, ["permissions"]);
      service.releaseDisplay(id);
      assert.equal(service.reserveDisplay(other).ok, true);
      service.releaseDisplay(id);
      assert.equal(service.reserveDisplay(id).ok, false);
      service.releaseDisplay(other);
      service.close();
      assert.equal(service.reserveDisplay(id).ok, false);
    },
  );
}
