import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  copyFile,
  mkdtemp,
  mkdir,
  writeFile,
  chmod,
  rm,
  realpath,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { build } from "esbuild";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
const root = fileURLToPath(new URL("../", import.meta.url)),
  scratch = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-capabilities-ui-")),
  ),
  data = path.join(scratch, "data"),
  project = path.join(scratch, "project"),
  fixture = path.join(root, "tests/fixtures/experience-server.mjs");
let runtime: Runtime | undefined, child: ReturnType<typeof spawn> | undefined;
const quote = (v: string) => "'" + v.replaceAll("'", "'\\''") + "'";
const connector = createServer(async (request, response) => {
  const mcp = new McpServer({ name: "selfme-test", version: "1" });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  mcp.registerTool(
    "read_probe",
    { description: "Read from this test service" },
    () => ({
      content: [{ type: "text", text: "Local connector result" }],
    }),
  );
  response.on("close", () => void mcp.close().catch(() => {}));
  try {
    await mcp.connect(transport);
    await transport.handleRequest(request, response);
  } catch {
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});
try {
  connector.listen(0, "127.0.0.1");
  await once(connector, "listening");
  const port = (connector.address() as { port: number }).port;
  await mkdir(data);
  await mkdir(project);
  await writeFile(
    path.join(project, "brief.md"),
    "先做本地摘录阅读器，查找，暂不做同步。",
  );
  runtime = new Runtime(new Store(path.join(data, "selfme.sqlite")), {
    client: new CodexRPC(process.execPath, [fixture]),
    toolInfo: { path: process.execPath, version: "fixture" },
  });
  const p = await runtime.command({ type: "project.add", path: project });
  const started = await runtime.command({
    type: "run.start",
    projectId: p.projectId!,
    text: "idea-flow 先研究已有简报并确定初版范围，尚不要实施。",
    commandId: randomUUID(),
  });
  let review;
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    review = runtime.snapshot().runs.find((r) => r.id === started.runId);
    if (review?.experience?.status === "review") break;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(
    review?.experience?.status,
    "review",
    JSON.stringify({
      status: review?.status,
      error: review?.error,
      summary: review?.summary,
      items: review?.items,
    }),
  );
  const custom = path.join(scratch, "local-method");
  await mkdir(custom);
  await writeFile(
    path.join(custom, "SKILL.md"),
    "---\nname: local-method\ndescription: Focused project method\nlicense: MIT\ncompatibility: Local files\nmetadata:\n  author: Capability test\n---\nUse the supplied brief.\n",
  );
  await writeFile(
    path.join(custom, "review-note.md"),
    "# Original review note\n",
  );
  await writeFile(
    path.join(custom, "preview-example.dat"),
    Buffer.from([0xff, 0, 0x41]),
  );
  const localPlugin = path.join(scratch, "local-plugin");
  await mkdir(path.join(localPlugin, "skills/review"), { recursive: true });
  await writeFile(
    path.join(localPlugin, "skills/review/SKILL.md"),
    "---\nname: review-ui\ndescription: Review the actual UI result\n---\nUse the real UI result.",
  );
  await writeFile(
    path.join(localPlugin, "guide.md"),
    "# Local plugin guide\nPreserve actual results.",
  );
  await copyFile(
    path.join(
      root,
      "resources/capabilities/workbench-samples/rea/Leafnote-1.4.0.zip",
    ),
    path.join(localPlugin, "review-materials.zip"),
  );
  await writeFile(
    path.join(localPlugin, "selfme-plugin.json"),
    JSON.stringify({
      schema: 1,
      name: "UI review",
      version: "2.4.1",
      skills: ["skills/review"],
      resources: ["guide.md", "review-materials.zip"],
    }),
  );
  await writeFile(
    path.join(scratch, "fixture.json"),
    JSON.stringify({
      projectId: p.projectId,
      conversationId: review!.conversationId,
      runId: review!.id,
      custom,
      localPlugin,
      project,
      connectorUrl: `http://127.0.0.1:${port}/mcp`,
    }),
  );
  await runtime.close();
  runtime = undefined;
  const codex = path.join(scratch, "codex");
  await writeFile(
    codex,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then\n echo 'codex-cli 0.167.0'\n exit 0\nfi\nexec ${quote(process.execPath)} ${quote(fixture)} "$@"\n`,
  );
  await chmod(codex, 0o700);
  const entry = path.join(scratch, "main.cjs");
  await build({
    entryPoints: [path.join(root, "scripts/smoke-capabilities-ui-main.ts")],
    outfile: entry,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
  });
  if (process.env.SELFME_REVIEW_DIR)
    await mkdir(process.env.SELFME_REVIEW_DIR, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SELFME_DATA_DIR: data,
    SELFME_CODEX_PATH: codex,
    SELFME_CAPABILITY_QA_DIR: scratch,
    SELFME_CAPABILITY_QA_NODE: process.execPath,
    SELFME_CAPABILITY_QA_ROOT: process.argv.includes("--packaged")
      ? process.env.SELFME_PACKAGE_ROOT ||
        path.join(
          root,
          `release/mac-${process.arch}/SelfMe.app/Contents/Resources/app.asar`,
        )
      : root,
    SELFME_WINDOW_TITLE: "SelfMe · 独立能力验收",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(createRequire(import.meta.url)("electron") as string, [entry], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "",
    error = "";
  child.stdout!.on("data", (b) => {
    output += String(b);
    process.stdout.write(b);
  });
  child.stderr!.on("data", (b) => {
    error = (error + String(b)).slice(-20000);
  });
  const timer = setTimeout(() => child?.kill("SIGTERM"), 180000);
  const [code] = await once(child, "exit");
  clearTimeout(timer);
  assert.equal(code, 0, error);
  assert.match(output, /"capabilitiesUI":true/, error);
} finally {
  await runtime?.close();
  if (child && child.exitCode === null) child.kill("SIGTERM");
  connector.closeAllConnections();
  await new Promise<void>((resolve) => connector.close(() => resolve()));
  await rm(scratch, { recursive: true, force: true });
}
