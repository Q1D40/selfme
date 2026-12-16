import type {
  Run,
  Snapshot,
} from "../../../packages/contracts/src/contracts.ts";

type RequestKind = "prevent-app-suspension" | "prevent-display-sleep";
type WorkSnapshot = Pick<
  Snapshot,
  "runs" | "agentRuns" | "computerUse" | "productOutlines" | "memoryDream"
>;
interface WakeOptions {
  desktopUnavailable?: boolean;
  keepDisplayAwake?: boolean;
  continueTasksWhenLocked?: boolean;
}

function canAdvance(run: Run) {
  return (
    (run.status === "starting" || run.status === "running") &&
    !run.waitingForRunId &&
    run.prompts.every((prompt) => prompt.blocking === false)
  );
}

function requiredPower(
  snapshot: WorkSnapshot | null,
  {
    desktopUnavailable,
    keepDisplayAwake,
    continueTasksWhenLocked = true,
  }: WakeOptions,
): RequestKind | null {
  if (!snapshot) return null;
  const { computerUse, memoryDream, productOutlines } = snapshot;
  const session = computerUse?.session;
  const desktopBlocked = desktopUnavailable || computerUse?.screenLocked;
  const waitingForWindow =
    session &&
    (desktopBlocked ||
      (session.state !== "active" &&
        session.state !== "launching" &&
        session.state !== "stopping" &&
        (session.state !== "resuming" || !!session.reason)));
  const authorizedWindowNeedsDisplay =
    !desktopBlocked &&
    session?.state === "active" &&
    session.window &&
    computerUse?.permissions.screen === "granted" &&
    (session.access === "observe" ||
      computerUse.permissions.input === "granted");
  let working =
    memoryDream?.job?.status === "running" ||
    !!productOutlines?.some((outline) => outline.status === "updating");
  let settlingPause = false;
  for (const runs of [snapshot.runs, snapshot.agentRuns ?? []]) {
    for (const run of runs) {
      // A requested pause can still be settling a tool action or saving state.
      if (run.status === "pausing") settlingPause = true;
      if (!canAdvance(run) || (waitingForWindow && session.runId === run.id))
        continue;
      if (
        authorizedWindowNeedsDisplay &&
        session.runId === run.id &&
        run.status === "running"
      )
        return "prevent-display-sleep";
      working = true;
    }
  }
  if (working && keepDisplayAwake && !desktopBlocked)
    return "prevent-display-sleep";
  return settlingPause || (working && continueTasksWhenLocked)
    ? "prevent-app-suspension"
    : null;
}

interface PowerSaveBlocker {
  start(kind: RequestKind): number;
  stop(id: number): boolean;
}

/** Owns the desktop's native sleep requests independently of any renderer. */
export class WorkAwake {
  private readonly requests = new Map<RequestKind, number>();

  constructor(private readonly blocker: PowerSaveBlocker) {}

  update(snapshot: WorkSnapshot | null, options: WakeOptions = {}) {
    const required = requiredPower(snapshot, options);
    // Electron gives display requests priority over system requests. Keeping the
    // system request across both modes preserves it when a window session ends.
    this.sync("prevent-app-suspension", required !== null);
    this.sync("prevent-display-sleep", required === "prevent-display-sleep");
  }

  private sync(kind: RequestKind, needed: boolean) {
    const id = this.requests.get(kind);
    try {
      if (needed && id === undefined) {
        this.requests.set(kind, this.blocker.start(kind));
      } else if (!needed && id !== undefined) {
        this.blocker.stop(id);
        this.requests.delete(kind);
      }
    } catch (error) {
      // Keep any unreleased handle so the next snapshot or quit can retry.
      console.warn("[SelfMe Power]", error);
    }
  }
}
