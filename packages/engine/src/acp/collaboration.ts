import { isDeepStrictEqual } from "node:util";
import { AGENT_TOOLS } from "../codex/agent-tools.ts";

/** Capture only canonical tools installed exactly once on this session's bridge. */
export function registeredCollaborationTools(tools: unknown[], prefix: string) {
  const registered = new Set<string>();
  for (const tool of AGENT_TOOLS) {
    const matches = tools.filter(
      (entry) => (entry as { name?: unknown } | null)?.name === tool.name,
    );
    if (matches.length === 1 && isDeepStrictEqual(matches[0], tool))
      registered.add(prefix + tool.name);
  }
  return registered;
}

/** One native turn. Neither a later update nor a permission title can establish
 * a tool's identity. Retired IDs stay retired through the end of the turn. */
export class SessionCollaborationCalls {
  private readonly calls = new Map<string, string | null>();
  constructor(private readonly registered: ReadonlySet<string>) {}

  observe(id: string, name: string, initial: boolean, closed: boolean) {
    if (!id) return;
    if (!this.calls.has(id) && initial && !closed && this.registered.has(name))
      this.calls.set(id, name);
    else if (closed || this.calls.get(id) !== name) this.calls.set(id, null);
  }

  consume(id: string, name: string) {
    if (!id) return false;
    const observed = this.calls.get(id);
    this.calls.set(id, null);
    return !!observed && observed === name;
  }
}
