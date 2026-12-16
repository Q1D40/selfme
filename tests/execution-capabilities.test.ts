import test from "node:test";
import assert from "node:assert/strict";
import { AgentRouter } from "../packages/engine/src/agent-client.ts";
import { CodexRPC } from "../packages/engine/src/codex/rpc.ts";
import { executionCapabilities } from "../packages/engine/src/execution-capabilities.ts";

test("all adapters declare execution mechanisms, while missing clients and undeclared capabilities are not guessed", () => {
  assert.equal(Object.keys(executionCapabilities).length, 8);
  for (const support of Object.values(executionCapabilities)) {
    assert.ok(
      support.independentSessions && support.dynamicTools && support.interrupt,
    );
    assert.ok(support.readOnly.mechanism);
  }
  const router = new AgentRouter();
  assert.equal(router.support("qwen").readOnly.mechanism, "unavailable");
  router.set("codex", new CodexRPC(process.execPath));
  const support = router.support("codex");
  assert.equal(support.readOnly.mechanism, "native-sandbox");
  support.readOnly.mechanism = "unavailable";
  assert.equal(router.support("codex").readOnly.mechanism, "native-sandbox");
  router.remove("codex");
  assert.equal(router.support("codex").independentSessions, false);
});
