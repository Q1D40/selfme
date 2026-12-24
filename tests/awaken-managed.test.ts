import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocketServer, WebSocket } from "ws";
import {
  runManaged,
  type PageAction,
} from "../scripts/awaken-managed-evaluation.ts";

// Adversarial replay of nested Live events on a private loopback. A managed
// response never has access to the desktop or even to a browser in this suite.
for (const fault of [
  "pending",
  "different response",
  "bad group",
  "partial",
  "replay",
  "none",
]) {
  test(
    "Managed evaluation uses only completed, unique and verified calls: " +
      fault,
    async (t) => {
      const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await once(server, "listening");
      t.after(() => {
        for (const s of server.clients) s.terminate();
        server.close();
      });
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const actions: PageAction[] = [];
      let rounds = 0,
        outputs = 0;
      server.on("connection", (s) => {
        s.on("error", () => {});
        const send = (data: unknown) => s.send(JSON.stringify(data));
        s.on("message", (packet) => {
          const e = JSON.parse(packet.toString());
          if (e.type === "session.start") {
            assert.equal(e.session.store, false);
            assert.equal(e.session.delegation.type, "responses");
            send({ type: "session.started" });
          }
          if (
            e.type === "response.item.create" &&
            e.item.type === "computer_call_output"
          ) {
            assert.equal(e.item.call_id, "tool-1");
            outputs++;
          }
          if (e.type !== "response.create") return;
          const id = "r" + rounds;
          const nested = (event: object) =>
            send({
              type: "response.event",
              delegation_id: "delegation",
              event,
            });
          nested({ type: "response.created", response: { id } });
          if (rounds === 1 || fault === "replay") {
            nested({
              type: "response.output_item.done",
              item: {
                type: "computer_call",
                call_id: "tool-1",
                status: "completed",
                pending_safety_checks:
                  fault === "pending" ? [{ id: "review" }] : [],
                actions: [
                  { type: "click", button: "left", x: 250, y: 140 },
                  ...(fault === "bad group"
                    ? [{ type: "keypress", keys: ["ENTER"] }]
                    : []),
                ],
              },
            });
          }
          nested({
            type:
              fault === "partial"
                ? "response.incomplete"
                : "response.completed",
            response: {
              id: fault === "different response" ? "unrelated" : id,
              status: "completed",
              output: [],
            },
          });
        });
      });
      const result = runManaged({
        fixture: "test",
        image: async () => "data:image/jpeg;base64,AA==",
        usage() {},
        request() {
          rounds++;
        },
        apply: async (a) => {
          actions.push(a);
        },
        local: () => new WebSocket("ws://127.0.0.1:" + address.port),
      });
      if (fault === "none") await result;
      else await assert.rejects(result, /without a verified response/);
      assert.equal(
        actions.length,
        fault === "none" || fault === "replay" ? 1 : 0,
      );
      assert.equal(outputs, actions.length);
    },
  );
}
