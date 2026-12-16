import { randomUUID } from "node:crypto";
import type {
  RunView,
  Snapshot,
} from "../../packages/contracts/src/contracts.ts";

/** Each case gets fresh state. Only enable the behavior the test needs. */
export function testRun(overrides: Partial<RunView> = {}): RunView {
  const at = "2026-01-01T00:00:00.000Z";
  return {
    id: randomUUID(),
    projectId: randomUUID(),
    toolId: "codex",
    goal: "Run checks",
    revision: 1,
    status: "completed",
    threadId: randomUUID(),
    turnId: randomUUID(),
    createdAt: at,
    updatedAt: at,
    summary: "",
    error: null,
    continuationCount: 0,
    emptyContinuations: 0,
    question: null,
    prompts: [],
    handoff: null,
    inputs: [],
    items: [],
    itemCount: 0,
    activity: { label: "", detail: null, since: at, lastEventAt: at },
    ...overrides,
  };
}

export function testSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    sequence: 0,
    projects: [],
    conversations: [],
    projectContexts: [],
    runs: [],
    tool: {
      name: "Codex",
      status: "unavailable",
      path: null,
      version: null,
      error: null,
    },
    ...overrides,
  };
}
