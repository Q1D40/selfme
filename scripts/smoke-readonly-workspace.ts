import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  access,
  rm,
  realpath,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { findCodex } from "../packages/engine/src/codex/executable.ts";
import { ReadonlyWorkspaces } from "../packages/engine/src/codex/readonly-workspace.ts";

/** Real OS enforcement through the installed CLI, with no model call. */
const dir = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "selfme-readonly-smoke-")),
);
const project = path.join(dir, "project"),
  manager = new ReadonlyWorkspaces();
await mkdir(project);
await writeFile(path.join(project, "canary.txt"), "original project content");
const tool = await findCodex();
let client: CodexRPC | null = null;
const toml = (value: unknown): string =>
  typeof value === "object" && value !== null
    ? "{" +
      Object.entries(value)
        .map(([k, v]) => JSON.stringify(k) + "=" + toml(v))
        .join(",") +
      "}"
    : JSON.stringify(value);
try {
  const space = await manager.prepare(
    "verify",
    {
      sandbox: { type: "workspaceWrite", networkAccess: false },
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
    },
    [project],
  );
  assert.ok(space);
  const profile = (space.config.permissions as Record<string, unknown>)[
    space.profile
  ];
  client = new CodexRPC(tool.path, [
    "app-server",
    "--listen",
    "stdio://",
    "-c",
    "default_permissions=" + JSON.stringify(space.profile),
    "-c",
    "permissions." + space.profile + "=" + toml(profile),
  ]);
  await client.connect();
  const code = `const fs=require('node:fs'),path=require('node:path');const original=fs.readFileSync('canary.txt','utf8');let denied=false;try{fs.writeFileSync('must-not-exist.txt','forbidden');}catch(e){if(!['EPERM','EACCES','EROFS'].includes(e.code))throw e;denied=true;}const temporary=fs.mkdtempSync(path.join(process.env.TMPDIR,'test-data-'));fs.writeFileSync(path.join(temporary,'database.json'),'{}');console.log(JSON.stringify({original,denied,temporary,temporaryWritable:true}));`;
  const result = await client.request<{
    exitCode: number;
    stdout: string;
    stderr: string;
  }>("command/exec", {
    cwd: project,
    permissionProfile: space.profile,
    command: [process.execPath, "-e", code],
    env: { TMPDIR: space.root, TMP: space.root, TEMP: space.root },
    timeoutMs: 10000,
  });
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = JSON.parse(result.stdout.trim());
  assert.equal(actual.original, "original project content");
  assert.equal(actual.denied, true);
  assert.equal(actual.temporaryWritable, true);
  assert.equal(
    await readFile(path.join(project, "canary.txt"), "utf8"),
    "original project content",
  );
  await assert.rejects(
    access(path.join(project, "must-not-exist.txt")),
    /ENOENT/,
  );
  await client.close();
  // A normal server can also select the same profile entirely within a thread.
  client = new CodexRPC(tool.path);
  await client.connect();
  const thread = await client.request<
    Parameters<ReadonlyWorkspaces["verify"]>[1]
  >("thread/start", {
    cwd: project,
    permissions: space.profile,
    config: space.config,
    ephemeral: true,
  });
  manager.verify(space, thread);
  console.log(
    JSON.stringify({
      passed: true,
      version: tool.version,
      modelCalls: 0,
      projectWriteDenied: true,
      isolatedTemporaryWrite: true,
      perThreadConfiguration: true,
      globalConfigurationChanged: false,
    }),
  );
} finally {
  await client?.close();
  await manager.close();
  await rm(dir, { recursive: true, force: true });
}
