import type {
  DesktopAPI,
  RendererCommand,
  Reply,
  Snapshot,
} from "./contracts.ts";
import type { ToolSettingsClient } from "./ui-services.ts";
import { emptyToolConfiguration } from "./ui-services.ts";

/** A synchronous UI view of the last Core snapshot; all mutations remain real IPC requests. */
export function createToolSettingsClient(
  send: DesktopAPI["send"],
  openTerminal?: ToolSettingsClient["openTerminal"],
) {
  let configurations: NonNullable<Snapshot["toolSettings"]> = {};
  const listeners = new Set<() => void>();
  function accept(snapshot: Snapshot) {
    if (!snapshot.toolSettings) return;
    const incoming = Object.fromEntries(
      Object.entries(snapshot.toolSettings).map(([id, view]) => [
        id,
        (view.revision ?? 0) < (configurations[id]?.revision ?? 0)
          ? configurations[id]
          : view,
      ]),
    );
    if (JSON.stringify(configurations) === JSON.stringify(incoming)) return;
    configurations = structuredClone(incoming);
    for (const listener of listeners) listener();
  }
  async function action(command: RendererCommand): Promise<Reply<null>> {
    try {
      const result = await send(command);
      if (!result.ok) return result;
      accept(result.value.snapshot);
      return { ok: true, value: null };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  const service: ToolSettingsClient = {
    read: (id) =>
      structuredClone(configurations[id] ?? emptyToolConfiguration(id)),
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    detect: (id, path) =>
      action({ type: "tool.detect", id, ...(path ? { path } : {}) }),
    openTerminal,
    package: (id, operation) =>
      action({ type: "tool.package", id, action: operation }),
    refreshModels: (id) => action({ type: "tool.models.refresh", id }),
    saveDefaults: (id, defaults) =>
      action({ type: "tool.defaults", id, defaults }),
  };
  return { service, accept };
}
