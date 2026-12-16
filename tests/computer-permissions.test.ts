import assert from "node:assert/strict";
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
