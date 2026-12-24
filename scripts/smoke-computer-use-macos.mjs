import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { NativeComputerDriver } from "../packages/engine/src/computer-driver.ts";
import { ComputerUseService } from "../packages/engine/src/computer-use.ts";
import { buildAwaken } from "./build-awaken.mjs";
import { buildComputerUse } from "./build-computer-use.mjs";

const execute = promisify(execFile);
const appRoot = fileURLToPath(new URL("../", import.meta.url));
const timedOnly = process.argv.includes("--timed-only");
const applicationsOnly = process.argv.includes("--applications-only");
assert.equal(
  process.platform,
  "darwin",
  "This check requires a macOS desktop.",
);
assert.ok(["arm64", "x64"].includes(process.arch));

const scratch = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-computer-use-")),
);
const bundle = path.join(
  scratch,
  process.argv.includes("--dock-only")
    ? "Local Desk Check.app"
    : "SelfMe Computer Use Check.app",
);
const executable = path.join(bundle, "Contents/MacOS/SelfMeComputerUseCheck");
const identifier = "ai.selfme.desktop.computer-use-check";
const observerBundle = path.join(scratch, "SelfMe Computer Use Observer.app");
const observerProgram = path.join(
  observerBundle,
  "Contents/MacOS/SelfMeComputerUseCheck",
);

async function readProbe(report) {
  const limit = performance.now() + 8000;
  for (;;) {
    try {
      return JSON.parse(await readFile(report, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT" || performance.now() >= limit) throw error;
      await delay(40);
    }
  }
}

async function waitFor(read, message) {
  const limit = performance.now() + 9000;
  do {
    const result = await read();
    if (result) return result;
    await delay(60);
  } while (performance.now() < limit);
  assert.fail(message);
}

async function verifyApplicationLifecycle() {
  await buildComputerUse();
  const driver = new NativeComputerDriver(
    "darwin",
    path.join(
      appRoot,
      "dist/computer-use/darwin",
      process.arch,
      "SelfMeComputerUse",
    ),
  );
  const service = new ComputerUseService(driver, () => {});
  const owner = { runId: randomUUID(), alive: () => true, allowControl: true };
  const approve = async (action) => {
    const state = action === "allow" ? "confirm" : action;
    const session = await waitFor(
      () => service.view().session?.state === state && service.view().session,
      "Expected application confirmation: " + action,
    );
    await service.control({
      type: "computer.session.control",
      action,
      runId: owner.runId,
      sessionId: session.id,
      revision: session.revision,
    });
  };
  const target = { applicationId: identifier, path: bundle };
  try {
    const lookup = await service.call(owner, {
      operation: "find",
      application: bundle,
    });
    assert.equal(lookup.value.installed, true);
    assert.deepEqual(lookup.value.apps, [
      {
        id: identifier,
        name: "SelfMe Computer Use Check",
        path: bundle,
        version: "1",
        running: false,
      },
    ]);
    const start = service.call(owner, {
      operation: "startApplication",
      application: bundle,
    });
    void start.catch(() => {});
    await approve("launch");
    const result = (await start).value;
    assert.equal(result.disposition, "started");
    assert.equal(result.managed, true);
    assert.equal(result.running, true);
    assert.equal(result.windowReady, true);
    assert.equal(service.view().session, null);
    for (const application of [
      identifier,
      "SelfMe Computer Use Check",
      "Computer Use Check",
      "SCU Check",
      "SelfMeComputerUseCheck",
    ]) {
      const match = (
        await service.call(owner, { operation: "find", application })
      ).value;
      assert.deepEqual(
        match.apps,
        [
          {
            id: identifier,
            name: "SelfMe Computer Use Check",
            path: bundle,
            version: "1",
            running: true,
          },
        ],
        application,
      );
    }
    assert.equal(
      (
        await service.call(owner, {
          operation: "find",
          application: "Computer Use Chec",
        })
      ).value.installed,
      false,
    );
    const status = await driver.call({
      operation: "applicationState",
      ...target,
    });
    assert.ok(status.process?.instance);
    const reused = (
      await service.call(owner, {
        operation: "startApplication",
        application: bundle,
      })
    ).value;
    assert.equal(reused.disposition, "reused");
    assert.equal(reused.managed, false);
    assert.deepEqual(
      (await driver.call({ operation: "applicationState", ...target })).process,
      status.process,
    );
    await assert.rejects(
      service.call(owner, {
        operation: "stopApplication",
        applicationRunId: reused.applicationRunId,
      }),
      /已在运行/,
    );
    const permissions = await driver.call({ operation: "permissions" });
    // Hide only our disposable app. A passive status request must leave it
    // hidden, an explicitly approved reopen must return that same instance.
    await writeFile(path.join(scratch, "hide-fixture"), "");
    const currentApp = () =>
      driver.call({
        operation: "applicationState",
        ...target,
        process: status.process,
      });
    await waitFor(async () => {
      const state = await currentApp();
      return state.running && !state.windowReady;
    }, "Fixture did not hide");
    const [selected] = await driver.call({
      operation: "find",
      application: bundle,
    });
    const reopened = await driver.call({
      operation: "launch",
      ...target,
      reopen: true,
      resolution: selected.resolution,
    });
    assert.deepEqual(reopened.process, status.process);
    await waitFor(
      async () => (await currentApp()).windowReady,
      "Hidden fixture did not return",
    );
    if (permissions.screen) {
      const bind = service.call(owner, {
        operation: "open",
        applicationRunId: result.applicationRunId,
        access: "observe",
      });
      void bind.catch(() => {});
      await approve("allow");
      const bound = (await bind).value;
      assert.equal(bound.applicationRunId, result.applicationRunId);
      assert.ok(bound.window.id);
      await service.call(owner, {
        operation: "close",
        sessionId: bound.sessionId,
      });
    }
    const stop = service.call(owner, {
      operation: "stopApplication",
      applicationRunId: result.applicationRunId,
    });
    void stop.catch(() => {});
    await approve("stop");
    assert.equal((await stop).value.stopped, true);
    assert.equal(
      (
        await driver.call({
          operation: "applicationState",
          ...target,
          process: status.process,
        })
      ).running,
      false,
    );
    console.log(
      JSON.stringify({
        applicationLifecycle: {
          discovery: true,
          shortNames: true,
          locationAndVersion: true,
          started: true,
          windowReady: true,
          reused: true,
          hiddenWindowRecovered: true,
          gracefulExit: true,
          nativeWindowHandoff: permissions.screen,
        },
      }),
    );
  } finally {
    const state = await driver
      .call({ operation: "applicationState", ...target })
      .catch(() => null);
    if (state?.process)
      await driver
        .call({
          operation: "stopApplication",
          ...target,
          process: state.process,
        })
        .catch(() => {});
    service.close();
  }
}

// Local transport only. Exercise the real Live controller and the system window
// driver against a fixture we create. No external API or microphone is used.
async function verifyDesktopService() {
  const helper = path.join(
    appRoot,
    "dist/computer-use/darwin",
    process.arch,
    "SelfMeComputerUse",
  );
  await buildComputerUse();
  const driver = new NativeComputerDriver("darwin", helper);
  const clicks = [];
  const service = new ComputerUseService(
    {
      platform: driver.platform,
      async call(request) {
        const result = await driver.call(request);
        if (request.operation === "act" && request.requireControlPress)
          clicks.push(result);
        return result;
      },
      close: () => driver.close(),
    },
    () => {},
  );
  const fixture = spawn(executable, ["fixture"], {
    stdio: ["pipe", "ignore", "ignore"],
  });
  const fixtures = [{ child: fixture, done: once(fixture, "exit") }];
  const owner = { runId: randomUUID(), alive: () => true, allowControl: true };
  const application = identifier;
  const title = "SelfMe Computer Use Check";
  const perform = (operation, extras = {}) =>
    service.call(owner, {
      sessionId: service.view().session?.id,
      operation,
      ...extras,
    });
  const control = (action, windowId) => {
    const { id, revision } = service.view().session;
    return service.control({
      type: "computer.session.control",
      runId: owner.runId,
      sessionId: id,
      revision,
      action,
      windowId,
    });
  };
  const observe = (screenshot = false) => perform("observe", { screenshot });
  const act = async (observation, action) => {
    try {
      return await perform("act", {
        observationId: observation.value.observationId,
        action,
      });
    } catch (error) {
      throw Error(
        `${action.kind} (${action.ref ?? "point"}): ${error.message}`,
        { cause: error },
      );
    }
  };
  const find = (observation, predicate) =>
    observation.value.elements.find(predicate);
  const desktopState = async () =>
    JSON.parse(
      (await execute(executable, ["desktop-state"], { timeout: 5000 })).stdout,
    );
  const requested = (state) =>
    waitFor(
      () => service.view().session?.state === state && service.view().session,
      `Expected scoped computer state ${state}`,
    );
  try {
    const targetWindow = await waitFor(
      async () =>
        (await driver.call({ operation: "list", application, title })).find(
          (window) => window.pid === fixture.pid,
        ),
      "Owned fixture did not become visible",
    );
    const observer = spawn(observerProgram, ["fixture-observer"], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    fixtures.push({ child: observer, done: once(observer, "exit") });
    const foregroundWindow = await waitFor(
      async () =>
        (
          await driver.call({
            operation: "list",
            application: identifier + ".observer",
          })
        ).find((window) => window.pid === observer.pid),
      "The owned foreground app did not create its window",
    );
    assert.equal(
      (await driver.call({ operation: "focus", window: targetWindow })).focused,
      true,
    );
    assert.equal(
      (await driver.call({ operation: "focus", window: foregroundWindow }))
        .focused,
      true,
    );
    const before = await waitFor(async () => {
      const state = await desktopState();
      return state.pid === observer.pid && state;
    }, "The second owned application did not take foreground focus");
    const admission = service.call(owner, {
      operation: "open",
      application,
      access: "control",
      window: title,
    });
    void admission.catch(() => {});
    const selection = await requested("confirm");
    assert.equal(selection.windows.length, 1);
    await control("allow", selection.windows[0].id);
    assert.equal((await admission).value.window.id, selection.windows[0].id);
    const first = await observe(true);
    const input = find(
      first,
      (element) => element.editable && element.role === "AXTextField",
    );
    assert.ok(input);
    const sample = "SelfMe 中文输入";
    assert.equal(
      (await act(first, { kind: "type", ref: input.ref, text: sample })).value
        .verified,
      true,
    );
    await assert.rejects(
      act(first, { kind: "click", point: { x: 0.4, y: 0.4 } }),
      /重新观察/,
    );
    let current = await observe();
    assert.ok(find(current, (element) => element.value === sample));
    let button = find(current, (element) => element.name === "Apply");
    assert.ok(button?.press);
    await act(current, { kind: "click", ref: button.ref });
    current = await waitFor(async () => {
      const result = await observe();
      return (
        find(result, (element) => element.value === `Applied 1 | ${sample}`) &&
        result
      );
    }, "Accessibility press did not reach the fixture");
    if (!timedOnly)
      assert.deepEqual(
        await desktopState(),
        before,
        "Scoped AX actions changed the user's foreground or physical pointer",
      );
    await waitFor(
      () => service.view().pointer,
      "The pointer is missing while the background target is visible",
    );
    observer.stdin.write("cover-primary\n");
    await waitFor(
      () => !service.view().pointer,
      "The pointer was drawn over the foreground window",
    );
    observer.stdin.write("uncover-primary\n");
    await waitFor(
      () => service.view().pointer,
      "The pointer did not reappear when the target was exposed",
    );
    const clickTargets = ["Apply", "Count"].map((name) =>
      find(current, (element) => element.name === name),
    );
    assert.ok(
      clickTargets.every((element) => element?.press && element.bounds),
    );
    const targets = clickTargets.map(({ bounds }) => ({
      x:
        targetWindow.bounds.x +
        targetWindow.bounds.width * (bounds.x + bounds.width / 2),
      y:
        targetWindow.bounds.y +
        targetWindow.bounds.height * (bounds.y + bounds.height / 2),
    }));
    const matchesTarget = (point, target) =>
      !!point &&
      Math.abs(point.x - target.x) < 2 &&
      Math.abs(point.y - target.y) < 2;
    const oldPointer = service.view().pointer;
    const repeat = perform("repeat", {
      observationId: current.value.observationId,
      repeat: {
        refs: clickTargets.map((element) => element.ref),
        count: 20,
        intervalMs: 3000,
      },
    });
    let repeatFailure;
    void repeat.catch((error) => {
      repeatFailure = error;
    });
    const firstClick = await waitFor(() => {
      if (repeatFailure) throw repeatFailure;
      const pointer = service.view().pointer;
      return pointer && pointer.at !== oldPointer.at && pointer;
    }, "The first timed click did not update the pointer");
    assert.ok(matchesTarget(firstClick, targets[0]));
    assert.equal(service.view().session.inputMode, "window");
    fixture.stdin.write("shift-primary\n");
    const moved = await waitFor(async () => {
      const windows = await driver.call({
        operation: "list",
        application,
        title,
      });
      return windows.find(
        (window) =>
          window.id === targetWindow.id &&
          window.bounds.x === targetWindow.bounds.x + 40 &&
          window.bounds.y === targetWindow.bounds.y + 20,
      );
    }, "The owned window did not move while the timed task was active");
    const movedTargets = targets.map((point) => ({
      x: point.x + 40,
      y: point.y + 20,
    }));
    assert.equal(
      (await driver.call({ operation: "focus", window: targetWindow })).focused,
      true,
    );
    await waitFor(() => {
      if (repeatFailure) throw repeatFailure;
      return clicks[1];
    }, "The second timed click did not reach the native driver after returning to the target");
    assert.ok(matchesTarget(clicks[1].point, movedTargets[1]));
    if (clicks[1].pointerVisible) {
      const pointer = service.view().pointer;
      assert.equal(pointer?.mode, "click");
      assert.ok(matchesTarget(pointer, movedTargets[1]));
    }
    await waitFor(async () => {
      const live = await driver.call({
        operation: "observe",
        window: moved,
        screenshot: false,
      });
      return live.elements.some(
        (element) => element.value === `Counted 3 | ${sample}`,
      );
    }, "The real second click did not reach the indicated control");
    assert.equal(
      (await driver.call({ operation: "focus", window: foregroundWindow }))
        .focused,
      true,
    );
    const timed = (await repeat).value.repeat;
    assert.equal(timed.completed, 20);
    assert.equal(clicks.length, timed.completed);
    assert.ok(
      clicks
        .slice(1)
        .every((click, index) =>
          matchesTarget(click.point, movedTargets[(index + 1) % 2]),
        ),
    );
    const gaps = timed.actions
      .slice(1)
      .map(
        (action, index) =>
          action.startedAtMs - timed.actions[index].startedAtMs,
      );
    assert.ok(gaps.every((gap) => gap >= 2900 && gap <= 3500));
    current = await observe();
    assert.ok(
      find(current, (element) => element.value === `Counted 21 | ${sample}`),
    );
    console.log(
      JSON.stringify({
        timedControlPresses: timed.completed,
        minClickIntervalMs: Math.min(...gaps),
        maxClickIntervalMs: Math.max(...gaps),
        timedPointerTracksControlAfterFocusChange: true,
      }),
    );
    if (timedOnly) {
      const closed = await perform("close", {
        observationId: current.value.observationId,
      });
      assert.equal(closed.value.verified, true);
      assert.equal(service.view().pointer, null);
      return;
    }
    button = find(current, (element) => element.name === "Apply");
    assert.ok(button?.bounds);
    const { x, y, width, height } = button.bounds;
    const point = { x: x + width / 2, y: y + height / 2 };
    const beforeConsent = await desktopState();
    const rejected = act(current, { kind: "click", point });
    void rejected.catch(() => {});
    await requested("foreground");
    assert.deepEqual(
      await desktopState(),
      beforeConsent,
      "A coordinate click moved the physical cursor before consent",
    );
    await control("foreground");
    assert.equal(
      (await rejected).value.performed,
      false,
      "Old click was replayed after consent",
    );
    await act(await observe(), { kind: "click", point });
    assert.equal(service.view().pointer?.mode, "click");
    current = await waitFor(async () => {
      const result = await observe();
      return (
        find(result, (element) => element.value === `Applied 22 | ${sample}`) &&
        result
      );
    }, "Coordinate click did not reach the fixture");
    fixture.stdin.write("focus-other\n");
    await waitFor(
      () => service.view().session?.state === "resuming",
      "Changing to the second window did not pause input",
    );
    assert.equal(service.view().pointer, null);
    const blocked = act(current, { kind: "click", point });
    assert.equal(
      (await driver.call({ operation: "focus", window: targetWindow })).focused,
      true,
    );
    assert.equal((await blocked).value.performed, false);
    const after = await observe(true);
    assert.notEqual(after.image?.imageUrl, first.image?.imageUrl);
    assert.ok(
      find(after, (element) => element.value === `Applied 22 | ${sample}`),
    );
    await act(after, {
      kind: "scroll",
      point: { x: 0.55, y: point.y },
      deltaY: 120,
    });
    const scrolled = await waitFor(async () => {
      const result = await observe();
      return (
        find(result, (element) => element.value === "Scroll received") && result
      );
    }, "The fixture did not receive the scroll events");
    await act(scrolled, {
      kind: "drag",
      point: { x: 0.55, y: point.y },
      destination: { x: 0.8, y: point.y },
    });
    await waitFor(async () => {
      const result = await observe();
      return find(result, (element) => element.value === "Drag received");
    }, "The fixture did not receive the drag events");
    await control("pause");
    assert.equal(service.view().session?.state, "paused");
    await control("end");
    assert.equal(service.view().session, null);
    for (const { child, done } of fixtures) {
      child.stdin.end();
      await done;
    }
    const installedApp = "com.apple.calculator";
    assert.equal(
      (await driver.call({ operation: "list", application: installedApp }))
        .length,
      0,
      "Close any existing Calculator window before this isolated check",
    );
    const matches = await service.call(owner, {
      operation: "find",
      application: installedApp,
    });
    assert.equal(
      matches.value.apps[0]?.id,
      installedApp,
      "The native app lookup missed Calculator",
    );
    const launch = service.call(owner, {
      operation: "open",
      application: installedApp,
      access: "control",
      launch: true,
    });
    void launch.catch(() => {});
    await requested("launch");
    assert.equal(
      (await driver.call({ operation: "list", application: installedApp }))
        .length,
      0,
    );
    await control("launch");
    assert.ok((await launch).value.window.id);
    const bound = await observe();
    assert.equal(
      (
        await perform("closeWindow", {
          observationId: bound.value.observationId,
        })
      ).value.closed,
      true,
    );
    assert.equal(service.view().session, null);
    console.log(
      JSON.stringify({
        production: {
          scopedCapture: `${first.value.width}x${first.value.height}`,
          unicode: true,
          accessibility: true,
          coordinateInput: true,
          scroll: true,
          drag: true,
          focusGuard: true,
          pause: true,
          staleInputRejected: true,
          foregroundUnchanged: true,
          hardwarePointerUnchanged: true,
          pointerOcclusion: true,
          foregroundConsent: true,
          nativeLookupLaunchAndClose: true,
        },
      }),
    );
  } finally {
    service.close();
    for (const { child, done } of fixtures) {
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await done;
    }
  }
}

try {
  await mkdir(path.dirname(executable), { recursive: true });
  await writeFile(
    path.join(bundle, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${identifier}</string>
  <key>CFBundleExecutable</key><string>SelfMeComputerUseCheck</string>
  <key>CFBundleName</key><string>${process.argv.includes("--awaken-desktop") ? "Local Desk Check" : "SelfMe Computer Use Check"}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
</dict></plist>\n`,
  );
  await execute(
    "/usr/bin/xcrun",
    [
      "swiftc",
      "-parse-as-library",
      "-target",
      `${process.arch === "x64" ? "x86_64" : "arm64"}-apple-macos14.0`,
      path.join(appRoot, "tests/fixtures/macos-computer-use.swift"),
      "-o",
      executable,
    ],
    { timeout: 45000 },
  );
  if (process.argv.includes("--dock-only")) {
    const folder = path.join(bundle, "Contents/Resources/zh_CN.lproj");
    await mkdir(folder, { recursive: true });
    await writeFile(
      path.join(folder, "InfoPlist.strings"),
      '"CFBundleName" = "松包";\n',
    );
  }
  await execute("/usr/bin/codesign", ["--force", "--sign", "-", bundle]);
  await execute("/usr/bin/codesign", ["--verify", "--strict", bundle]);
  if (process.argv.includes("--awaken-desktop")) {
    const { build } = await import("esbuild");
    const { createRequire } = await import("node:module");
    const entry = path.join(scratch, "desktop.cjs");
    const helper = path.join(
      appRoot,
      "dist/computer-use/darwin",
      process.arch,
      "SelfMeComputerUse",
    );
    // A post-package rerun must test the native build that was just verified.
    if (!process.argv.includes("--reuse-helper"))
      await Promise.all([buildComputerUse(), buildAwaken()]);
    await build({
      entryPoints: [path.join(appRoot, "scripts/smoke-awaken-desktop.mjs")],
      outfile: entry,
      bundle: true,
      format: "cjs",
      platform: "node",
      external: ["electron"],
    });
    const result = await execute(
      createRequire(import.meta.url)("electron"),
      [
        entry,
        helper,
        executable,
        path.join(appRoot, "dist/awaken/darwin", process.arch, "SelfMeAwaken"),
        ...process.argv.filter(
          (a) =>
            a === "--web-only" ||
            a === "--quit-only" ||
            a === "--dock-only" ||
            a === "--follow-up-only" ||
            a === "--gestures-only",
        ),
      ],
      { timeout: 114000 },
    );
    console.log(result.stdout.trim());
  } else if (applicationsOnly) {
    await verifyApplicationLifecycle();
  } else {
    await mkdir(path.dirname(observerProgram), { recursive: true });
    await copyFile(executable, observerProgram);
    const info = await readFile(
      path.join(bundle, "Contents/Info.plist"),
      "utf8",
    );
    await writeFile(
      path.join(observerBundle, "Contents/Info.plist"),
      info.replace(identifier, identifier + ".observer"),
    );
    await execute("/usr/bin/codesign", [
      "--force",
      "--sign",
      "-",
      observerBundle,
    ]);

    const direct = JSON.parse(
      (await execute(executable, ["permissions"], { timeout: 5000 })).stdout,
    );
    const standalone = [];
    for (let launch = 1; launch <= 2; launch++) {
      const report = path.join(scratch, `permissions-${launch}.json`);
      await execute(
        "/usr/bin/open",
        ["-g", "-n", bundle, "--args", "permissions", report],
        { timeout: 12000 },
      );
      standalone.push(await readProbe(report));
    }
    assert.notEqual(standalone[0].pid, standalone[1].pid);
    assert.deepEqual(
      standalone[0].permissions,
      standalone[1].permissions,
      "Permission status changed between independent launches.",
    );
    console.log(
      JSON.stringify({
        developmentLaunch: direct,
        independentLaunches: standalone,
      }),
    );
    const { screenCapture, accessibility, postInput } = direct.permissions;
    if (screenCapture && accessibility && postInput) {
      if (!timedOnly) {
        const result = await execute(executable, ["verify"], {
          timeout: 25000,
        });
        console.log(JSON.stringify({ fixture: JSON.parse(result.stdout) }));
      }
      await verifyDesktopService();
    } else {
      process.exitCode = 1;
      console.error(
        "Native fixture requires screen capture, Accessibility and event posting in the current launch context.",
      );
    }
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
