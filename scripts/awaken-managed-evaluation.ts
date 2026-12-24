// Evaluation only. The runner owns a local, offline test page. This module
// never receives a native desktop adapter, audio input or the app's API key.
import { WebSocket } from "ws";
import { z } from "zod";
import {
  awakenModel,
  awakenBackend,
} from "../packages/contracts/src/awaken.ts";

const action = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("click"),
    x: z.number().int(),
    y: z.number().int(),
    button: z.literal("left"),
  }),
  z.object({ type: z.literal("type"), text: z.string().min(1).max(64) }),
  z.object({ type: z.literal("screenshot") }),
]);
const call = z.object({
  type: z.literal("computer_call"),
  call_id: z.string().min(1).max(256),
  actions: z.array(action).min(1).max(4),
  pending_safety_checks: z.array(z.unknown()).max(0).optional(),
  status: z.literal("completed").optional(),
});
export type PageAction = z.infer<typeof action>;
export interface ManagedTest {
  key?: string;
  fixture: string;
  image(): Promise<string>;
  apply(action: PageAction): Promise<void>;
  usage(u: unknown): void;
  request(): void;
  // Used only by loopback tests. A key always pins the official host.
  local: () => WebSocket;
}
export function runManaged(o: ManagedTest): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = o.key
      ? new WebSocket("wss://api.openai.com/v1/live/sessions", {
          headers: { Authorization: "Bearer " + o.key },
          followRedirects: false,
          handshakeTimeout: 5000,
          maxPayload: 2 * 1024 * 1024,
          perMessageDeflate: false,
        })
      : o.local();
    let closed = false,
      started = false,
      rounds = 0;
    const timer = setTimeout(() => finish(false), 45000);
    const finish = (ok: boolean) => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      s.terminate();
      if (ok) resolve();
      else
        reject(Error("Managed evaluation stopped without a verified response"));
    };
    const send = (item: object) => {
      if (closed) throw Error("evaluation closed");
      s.send(JSON.stringify(item));
    };
    s.on("error", () => finish(false));
    s.on("close", () => finish(false));
    s.on("open", () =>
      send({
        type: "session.start",
        session: {
          model: awakenModel,
          store: false,
          audio: {
            format: { type: "audio/pcm", rate: 24000 },
            output: { voice: "marin" },
          },
          instructions:
            "Delegate the user's screen request. Do not speak or act on your own.",
          delegation: {
            type: "responses",
            responses: {
              model: awakenBackend,
              tools: [{ type: "computer" }],
              instructions:
                "This is an offline test desktop. Use the computer tool on the supplied image. Only left click, type the exact requested value and take screenshots. Never press keys, submit, save or change another field. Verify the result and stop.",
            },
          },
        },
      }),
    );
    let responseId = "",
      delegation = "";
    const ids = new Set<string>(),
      responses = new Set<string>();
    let pending: z.infer<typeof call> | undefined;
    async function ask(item: object) {
      if (++rounds > 6) throw Error("turn limit");
      o.request();
      send({ type: "response.item.create", item });
      send({ type: "response.create" });
    }
    // Finish assembling tool calls before dispatch. Live's completion
    // envelope may have an empty output array, even with a pending call.
    const receive = async (raw: string) => {
      if (closed) return;
      const packet = JSON.parse(raw);
      if (packet.type === "error" || packet.type === "session.ended")
        return finish(false);
      if (packet.type === "session.started") {
        if (started) return finish(false);
        started = true;
        await ask({
          type: "message",
          role: "user",
          content: [
            { type: "input_text", text: o.fixture },
            { type: "input_image", image_url: await o.image(), detail: "high" },
          ],
        });
        return;
      }
      if (packet.type !== "response.event") return;
      const e = packet.event;
      if (!started || !packet.delegation_id) return finish(false);
      if (e.type === "response.created") {
        const id = e.response?.id;
        if (responseId || !id || responses.has(id)) return finish(false);
        responseId = id;
        responses.add(id);
        delegation = packet.delegation_id;
        return;
      }
      if (
        !responseId ||
        packet.delegation_id !== delegation ||
        (e.response_id && e.response_id !== responseId)
      )
        return finish(false);
      if (e.type === "response.output_item.done") {
        if (["message", "reasoning"].includes(e.item.type)) return;
        if (pending) return finish(false);
        pending = call.parse(e.item);
        if (ids.has(pending.call_id)) return finish(false);
        ids.add(pending.call_id);
      } else if (
        [
          "response.failed",
          "response.incomplete",
          "response.cancelled",
          "error",
        ].includes(e.type)
      ) {
        finish(false);
      } else if (e.type === "response.completed") {
        if (e.response.id !== responseId || e.response.status !== "completed")
          return finish(false);
        o.usage(e.response.usage);
        responseId = "";
        if (!pending) return finish(true);
        const { actions, call_id } = pending;
        pending = undefined;
        for (const a of actions) {
          if (closed) return;
          if (a.type !== "screenshot") await o.apply(a);
        }
        await ask({
          type: "computer_call_output",
          call_id,
          output: {
            type: "computer_screenshot",
            image_url: await o.image(),
          },
        });
      }
    };
    let chain = Promise.resolve();
    s.on("message", (raw) => {
      chain = chain
        .then(() => receive(raw.toString()))
        .catch(() => finish(false));
    });
  });
}
