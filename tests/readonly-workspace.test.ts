import { test } from "node:test";
import assert from "node:assert/strict";
import { access, realpath } from "node:fs/promises";
import os from "node:os";
import { ReadonlyWorkspaces } from "../packages/engine/src/codex/readonly-workspace.ts";
import type { NativePermissionPolicy } from "../packages/contracts/src/contracts.ts";
const policy: NativePermissionPolicy = {
  sandbox: { type: "workspaceWrite", networkAccess: false },
  approvalPolicy: "on-request",
  approvalsReviewer: "user",
};

test("only the owned test directory is writable and its per-thread profile is removed on close", async () => {
  const manager = new ReadonlyWorkspaces();
  let root = "";
  try {
    const space = await manager.prepare("verify", policy, ["/a/project"]);
    assert.ok(space);
    root = space.root;
    const profiles = space.config.permissions as Record<
      string,
      {
        extends: string;
        filesystem: Record<string, string>;
        network: { enabled: boolean };
      }
    >;
    assert.deepEqual(profiles[space.profile].filesystem, {
      ":root": "read",
      [root]: "write",
    });
    assert.equal(profiles[space.profile].network.enabled, false);
    assert.equal(space.config["shell_environment_policy.set.TMPDIR"], root);
    assert.equal(
      await manager.prepare("verify", policy, ["/a/project"]),
      space,
    );
    const response = {
      activePermissionProfile: { id: space.profile },
      sandbox: {
        type: "workspaceWrite",
        writableRoots: [root],
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      },
    };
    manager.verify(space, response);
    assert.throws(
      () =>
        manager.verify(space, {
          ...response,
          sandbox: { ...response.sandbox, writableRoots: [root, "/a/project"] },
        }),
      /权限边界/,
    );
    assert.throws(
      () =>
        manager.verify(space, {
          ...response,
          sandbox: { ...response.sandbox, networkAccess: true },
        }),
      /权限边界/,
    );
    const changed = await manager.prepare(
      "verify",
      { ...policy, sandbox: { type: "workspaceWrite", networkAccess: true } },
      ["/a/project"],
    );
    assert.ok(changed);
    assert.notEqual(changed.root, root);
    assert.throws(
      () =>
        manager.verify(space, {
          ...response,
          sandbox: { ...response.sandbox, excludeSlashTmp: false },
        }),
      /权限边界/,
    );
    assert.throws(
      () =>
        manager.verify(space, {
          ...response,
          activePermissionProfile: { id: "another-profile" },
        }),
      /权限边界/,
    );
  } finally {
    await manager.close();
  }
  await assert.rejects(access(root), /ENOENT/);
});
test("explicit read-only, named profiles, excluded temp paths and a project enclosing temp space receive no new write grant", async () => {
  const manager = new ReadonlyWorkspaces();
  try {
    assert.equal(
      await manager.prepare(
        "readonly",
        { ...policy, sandbox: { type: "readOnly" } },
        ["/a/project"],
      ),
      null,
    );
    assert.equal(
      await manager.prepare(
        "named",
        { ...policy, activePermissionProfile: { id: "user-owned" } },
        ["/a/project"],
      ),
      null,
    );
    assert.equal(
      await manager.prepare(
        "no-temp",
        {
          ...policy,
          sandbox: { type: "workspaceWrite", excludeTmpdirEnvVar: true },
        },
        ["/a/project"],
      ),
      null,
    );
    assert.equal(
      await manager.prepare("inside-project", policy, [
        await realpath(os.tmpdir()),
      ]),
      null,
    );
  } finally {
    await manager.close();
  }
});
