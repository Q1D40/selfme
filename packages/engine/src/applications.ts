import { randomUUID } from "node:crypto";
import {
  ComputerDriverError,
  type ComputerDriver,
  type NativeApplicationLaunch,
  type NativeApplicationProcess,
  type NativeApplicationState,
  type NativeComputerApp,
} from "./computer-driver.ts";

export interface ApplicationRun {
  id: string;
  scope: string;
  app: NativeComputerApp;
  disposition: NativeApplicationLaunch["disposition"];
  process?: NativeApplicationProcess;
}

export class ApplicationService {
  private readonly runs = new Map<string, ApplicationRun>();

  constructor(private readonly driver: ComputerDriver) {}

  find(application: string) {
    return this.driver.call<NativeComputerApp[]>({
      operation: "find",
      application,
    });
  }

  describe({ id, name, path, version, running }: NativeComputerApp) {
    return {
      id,
      name,
      path: path ?? undefined,
      version: version ?? undefined,
      running,
    };
  }

  recentRuns(scope: string, apps: NativeComputerApp[]) {
    return [...this.runs.values()]
      .filter(
        (record) =>
          record.scope === scope &&
          apps.some(
            (app) => app.id === record.app.id && app.path === record.app.path,
          ),
      )
      .slice(-20)
      .reverse()
      .map((record) => ({
        id: record.app.id,
        applicationRunId: record.id,
        managed: record.disposition === "started" && !!record.process,
      }));
  }

  findRun(scope: string, id: string) {
    const record = this.runs.get(id);
    if (!record || record.scope !== scope)
      throw new ComputerDriverError(
        "application_scope",
        "这条应用运行记录不属于当前对话。请重新查找应用。",
      );
    return record;
  }

  private state(app: NativeComputerApp, process?: NativeApplicationProcess) {
    return this.driver.call<NativeApplicationState>({
      operation: "applicationState",
      applicationId: app.id,
      path: app.path,
      process,
    });
  }

  private receipt(record: ApplicationRun, state: NativeApplicationState) {
    return {
      applicationRunId: record.id,
      application: this.describe({ ...record.app, running: state.running }),
      disposition: record.disposition,
      managed: record.disposition === "started" && !!record.process,
      running: state.running,
      windowReady: state.windowReady,
      ...(state.running && !state.windowReady
        ? {
            guidance:
              "The application is running without an available window. If asked to open and control it, use open once with application, access=control and launch=true. If that fails, stop probing and ask the user to show the target window. Do not substitute a different app, inspect other processes or invoke shell commands.",
          }
        : {}),
    };
  }

  private remember(
    scope: string,
    app: NativeComputerApp,
    disposition: NativeApplicationLaunch["disposition"],
    process?: NativeApplicationProcess,
  ) {
    const record = { id: randomUUID(), scope, app, disposition, process };
    this.runs.set(record.id, record);
    return record;
  }

  async reuse(scope: string, app: NativeComputerApp) {
    if (!app.running) return;
    const state = await this.state(app);
    if (state.running)
      return this.receipt(
        this.remember(scope, app, "reused", state.process),
        state,
      );
  }

  async start(scope: string, app: NativeComputerApp, reopen: boolean) {
    const launch = await this.driver.call<NativeApplicationLaunch>({
      operation: "launch",
      applicationId: app.id,
      path: app.path,
      resolution: app.resolution,
      reopen,
    });
    if (!launch.launched)
      throw new ComputerDriverError("application", "应用未能打开。");
    return this.remember(
      scope,
      app,
      launch.disposition ?? "requested",
      launch.process,
    );
  }

  async status(record: ApplicationRun) {
    return this.receipt(record, await this.state(record.app, record.process));
  }

  assertCanStop(record: ApplicationRun) {
    if (record.disposition !== "started" || !record.process)
      throw new ComputerDriverError(
        "application_unowned",
        "这款应用已在运行或由系统接管启动。可以通过选定窗口关闭。",
      );
    return record.process;
  }

  async stop(record: ApplicationRun) {
    const process = this.assertCanStop(record);
    const result = await this.driver.call<
      NativeApplicationState & { requested: boolean }
    >({
      operation: "stopApplication",
      applicationId: record.app.id,
      path: record.app.path,
      process,
    });
    return {
      ...this.receipt(record, result),
      requested: result.requested,
      stopped: !result.running,
    };
  }
}
