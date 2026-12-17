import assert from "node:assert/strict";
import test from "node:test";
import { ComputerRecovery } from "../packages/engine/src/computer-recovery.ts";

const first = { type: "mcpToolCall", server: "cua_repl", id: "first" };
const verify = { ...first, id: "verify" };
const failed = {
  ...first,
  status: "failed",
  error: { message: "input_required did not complete within 10 MRTR rounds" },
};
const delay = 45000;

test("ordinary long actions and another tool's unrelated requests stay active", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const recovery = new ComputerRecovery(
    "turn",
    delay,
    () => assert.fail("unexpected pause"),
    () => false,
  );
  recovery.item(first, false);
  t.mock.timers.tick(3 * delay);
  recovery.item(failed, true);
  recovery.item({ ...verify, server: "computer_use" }, false);
  t.mock.timers.tick(3 * delay);
  recovery.close();
  assert.equal(recovery.uncertain, false);
});

test("a prompt protects a silent follow-up and actual progress resets its timeout", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let waiting = true;
  let pauses = 0;
  const recovery = new ComputerRecovery(
    "turn",
    delay,
    () => {
      pauses++;
    },
    () => waiting,
  );
  recovery.item(failed, true);
  recovery.item(verify, false);
  t.mock.timers.tick(delay);
  assert.equal(pauses, 0);
  waiting = false;
  t.mock.timers.tick(delay - 1);
  recovery.progress(verify.id);
  t.mock.timers.tick(delay - 1);
  recovery.progress("unrelated");
  assert.equal(pauses, 0);
  t.mock.timers.tick(1);
  assert.equal(pauses, 1);
  assert.equal(recovery.uncertain, true);
  recovery.close();
});

test("a successful verification or a closed turn cancels a native recovery timeout", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const recovery = new ComputerRecovery(
    "turn",
    delay,
    () => assert.fail("unexpected pause"),
    () => false,
  );
  recovery.item(failed, true);
  recovery.item(verify, false);
  recovery.item({ ...verify, status: "completed" }, true);
  assert.equal(recovery.uncertain, false);
  recovery.item({ ...first, id: "next" }, false);
  t.mock.timers.tick(2 * delay);
  recovery.close();
  recovery.item(failed, true);
  recovery.item(verify, false);
  recovery.close();
  t.mock.timers.tick(2 * delay);
});
