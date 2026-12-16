import type {
  SoftwareUpdateCommand,
  SoftwareUpdateReply,
} from "./software-updates.ts";
import type {
  SoftwareUpdateClient,
  SoftwareUpdateView,
} from "./ui-services.ts";
import { emptySoftwareUpdateView } from "./ui-services.ts";

/** Preload cache: native state is authoritative, even if an older IPC reply arrives late. */
export function createSoftwareUpdateClient(
  send: (c: SoftwareUpdateCommand) => Promise<SoftwareUpdateReply>,
) {
  let view = emptySoftwareUpdateView();
  const listeners = new Set<(view: SoftwareUpdateView) => void>();
  function accept(next: SoftwareUpdateView) {
    if ((next.revision ?? 0) < (view.revision ?? 0)) return;
    if (JSON.stringify(view) === JSON.stringify(next)) return;
    view = structuredClone(next);
    for (const listener of listeners) listener(structuredClone(view));
  }
  const service: SoftwareUpdateClient = {
    read: () => structuredClone(view),
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async action(action, enabled) {
      try {
        const reply = await send({
          type: "action",
          action,
          ...(enabled !== undefined ? { enabled } : {}),
        });
        accept(reply.view);
        return reply.result;
      } catch {
        return { ok: false, error: "未能连接更新服务，请稍后重试。" };
      }
    },
  };
  async function refresh() {
    const reply = await send({ type: "read" });
    accept(reply.view);
  }
  return { service, accept, refresh };
}
