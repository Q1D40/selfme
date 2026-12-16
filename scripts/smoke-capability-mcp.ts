import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, writeFile, chmod, rm, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";
import { Runtime } from "../packages/engine/src/runtime.ts";
import { Store } from "../packages/engine/src/store.ts";
const dir = await mkdtemp(path.join(os.tmpdir(), "selfme-mcp-real-")),
  command = path.join(dir, "mcp-probe.mjs");
await writeFile(
  command,
  `#!${process.execPath}\nimport readline from 'node:readline';const send=v=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...v})+'\\n');readline.createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);if(r.id===undefined)return;let result={};if(r.method==='initialize')result={protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'selfme-owned-probe',version:'1.0.0'}};if(r.method==='tools/list')result={tools:[{name:'read_probe',description:'Read this owned probe',inputSchema:{type:'object',properties:{}}}]};if(r.method==='tools/call')result={content:[{type:'text',text:'owned probe observed'}]};if(r.method==='resources/list')result={resources:[]};if(r.method==='resources/templates/list')result={resourceTemplates:[]};send({id:r.id,result});});`,
);
await chmod(command, 0o700);
const http = createServer((request, response) => {
  if (request.method !== "POST") {
    response.writeHead(405, { Allow: "POST" }).end();
    return;
  }
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const input = JSON.parse(body);
    if (input.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    let result: unknown = {};
    if (input.method === "initialize")
      result = {
        protocolVersion: input.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "selfme-owned-http-probe", version: "1.0.0" },
      };
    if (input.method === "tools/list")
      result = {
        tools: [
          {
            name: "read_http_probe",
            description: "Read this owned HTTP probe",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      };
    if (input.method === "tools/call")
      result = {
        content: [{ type: "text", text: "owned HTTP probe observed" }],
      };
    if (input.method === "resources/list") result = { resources: [] };
    if (input.method === "resources/templates/list")
      result = { resourceTemplates: [] };
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: input.id, result }));
  });
});
http.listen(0, "127.0.0.1");
await once(http, "listening");
const port = (http.address() as { port: number }).port;
const configFile = path.join(
  process.env.CODEX_HOME || path.join(os.homedir(), ".codex"),
  "config.toml",
);
async function configHash() {
  try {
    return createHash("sha256")
      .update(await readFile(configFile))
      .digest("hex");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
const configBefore = await configHash();
const runtime = new Runtime(new Store(path.join(dir, "state.sqlite")));
try {
  const added = await runtime.command({
    type: "capabilities.add",
    input: {
      section: "mcp",
      name: "隔离连接检查",
      summary: "真实 MCP 传输检查，不调用模型。",
      source: { kind: "command", location: command },
    },
    expectedRevision: 0,
  });
  const entry = added.snapshot.capabilities!.entries.find(
    (e) => e.source?.location === command,
  )!;
  assert.equal(entry.availability.available, false);
  const result = await runtime.command({
    type: "capabilities.change",
    id: entry.id,
    action: "connect",
    expectedRevision: added.snapshot.capabilities!.revision,
  });
  assert.equal(
    result.snapshot.capabilities!.entries.find((e) => e.id === entry.id)
      ?.availability.available,
    true,
  );
  await runtime.command({
    type: "capabilities.change",
    id: entry.id,
    action: "remove-custom",
    expectedRevision: result.snapshot.capabilities!.revision,
  });
  const custom = await runtime.command({
    type: "capabilities.add",
    expectedRevision: runtime.capabilities.snapshot().revision,
    input: {
      section: "connectors",
      name: "HTTP connector",
      summary: "Actual HTTP MCP transport",
      source: { kind: "http", location: `http://127.0.0.1:${port}/mcp` },
    },
  });
  const httpEntry = custom.snapshot.capabilities!.entries.find(
    (e) => e.name === "HTTP connector",
  )!;
  assert.equal(httpEntry.availability.available, false);
  const connected = await runtime.command({
    type: "capabilities.change",
    id: httpEntry.id,
    action: "connect",
    expectedRevision: custom.snapshot.capabilities!.revision,
  });
  assert.equal(
    connected.snapshot.capabilities!.entries.find((e) => e.id === httpEntry.id)!
      .availability.available,
    true,
  );
  const disconnected = await runtime.command({
    type: "capabilities.change",
    id: httpEntry.id,
    action: "disconnect",
    expectedRevision: connected.snapshot.capabilities!.revision,
  });
  assert.equal(
    disconnected.snapshot.capabilities!.entries.find(
      (e) => e.id === httpEntry.id,
    )!.availability.available,
    false,
  );
  assert.equal(runtime.snapshot().runs.length, 0);
  assert.equal(runtime.snapshot().conversations.length, 0);
  assert.equal(
    await configHash(),
    configBefore,
    "CLI global configuration changed",
  );
  console.log(
    JSON.stringify({
      passed: true,
      transport: "SelfMe → MCP stdio and HTTP connector → tools/list",
      modelTurns: 0,
      globalConfigurationChanged: false,
    }),
  );
} finally {
  await runtime.close();
  http.closeAllConnections();
  await new Promise<void>((resolve) => http.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
}
