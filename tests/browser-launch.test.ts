import test from "node:test";
import assert from "node:assert/strict";
import { browserPageCommand } from "../packages/engine/src/browser-launch.ts";

test("macOS ordinary links use native open requests and preserve profile arguments", () => {
  const command = browserPageCommand(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "https://example.org/notes",
    { profileDirectory: "Profile 2", userDataDirectory: "/owned/browser data" },
    "darwin",
  );
  assert.deepEqual(command, {
    command: "/usr/bin/open",
    args: [
      "-n",
      "-a",
      "/Applications/Google Chrome.app",
      "https://example.org/notes",
      "--args",
      "--user-data-dir=/owned/browser data",
      "--profile-directory=Profile 2",
    ],
    waitForExit: true,
  });
});

test("Ordinary links open directly in Edge in the selected browser", () => {
  const url = "https://example.org/";
  const command = browserPageCommand(
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    url,
    {},
    "darwin",
  );
  assert.deepEqual(command.args, [
    "-a",
    "/Applications/Microsoft Edge.app",
    url,
  ]);
});

test("Windows and Linux retain direct browser launches without a shell", () => {
  for (const platform of ["win32", "linux"] as const) {
    const command = browserPageCommand(
      "/owned/browser",
      "https://example.org/",
      { profileDirectory: "Default" },
      platform,
    );
    assert.deepEqual(command, {
      command: "/owned/browser",
      args: ["--profile-directory=Default", "https://example.org/"],
      waitForExit: false,
    });
  }
});

test("browser page launch rejects executable URL schemes and invalid Mac application paths", () => {
  for (const url of ["javascript:alert(1)", "file:///etc/passwd", "--args"])
    assert.throws(() => browserPageCommand("/owned/browser", url, {}, "linux"));
  assert.throws(() =>
    browserPageCommand("/owned/browser", "https://example.org/", {}, "darwin"),
  );
});
