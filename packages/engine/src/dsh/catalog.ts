import { DshConnection } from "./connection.ts";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { dshSurface } from "./surface.ts";
type Value = Record<string, unknown>;
export const object = (v: unknown): Value =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Value) : {};
export const text = (v: unknown) => (typeof v === "string" ? v : "");
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export function dshRoute(value: string, fallback?: string) {
  try {
    const route = JSON.parse(value);
    if (
      Array.isArray(route) &&
      route.length === 2 &&
      route.every((v) => typeof v === "string" && v.length)
    )
      return { provider: route[0] as string, model: route[1] as string };
  } catch {}
  if (fallback && value && !/[\u0000-\u001f]/.test(value))
    return { provider: fallback, model: value };
  throw new Error("DeepSeek Harness 未返回有效的原生模型标识。");
}

/** ACP supplies the native catalog; sessions here never submit a prompt. */
export class DshCatalog {
  private rpc: DshConnection | null = null;
  private session: Value | null = null;
  private cwd = "";
  private scratch = "";
  private launchScratch = "";
  constructor(private executable: string) {}
  async open(cwd?: string, refresh = false) {
    if (!cwd) {
      if (!this.scratch)
        this.scratch = await realpath(
          await mkdtemp(path.join(os.tmpdir(), "selfme-dsh-catalog-")),
        );
      cwd = this.scratch;
    }
    if (!refresh && this.rpc && this.session && this.cwd === cwd)
      return this.session;
    await this.disconnect();
    this.launchScratch = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "selfme-dsh-catalog-launch-")),
    );
    const patch = path.join(this.launchScratch, "launch.json");
    await writeFile(
      patch,
      JSON.stringify(await dshSurface(this.launchScratch, "acp")),
      { mode: 0o600 },
    );
    const rpc = new DshConnection(
      this.executable,
      ["--profile", "web", "--patch", patch],
      cwd,
    );
    this.rpc = rpc;
    this.cwd = cwd;
    const init = await rpc.connect();
    if (object(init.agentInfo).name !== "deepseek-harness-acp")
      throw new Error("当前程序没有提供 DeepSeek Harness ACP 接口。");
    this.session = await rpc.request<Value>("session/new", {
      cwd,
      mcpServers: [],
    });
    if (!text(this.session.sessionId))
      throw new Error("DeepSeek Harness 未返回模型目录会话。");
    return this.session;
  }
  option(category: string) {
    return list(this.session?.configOptions)
      .map(object)
      .find((o) => o.category === category && o.type === "select");
  }
  values(category: string) {
    return list(this.option(category)?.options)
      .map(object)
      .flatMap((o) => (Array.isArray(o.options) ? o.options.map(object) : [o]));
  }
  current() {
    return text(this.option("model")?.currentValue);
  }
  effort() {
    const effort = text(this.option("thought_level")?.currentValue);
    return effort && effort !== "__provider_default__" ? effort : undefined;
  }
  async select(model: string) {
    const result = await this.rpc!.request<Value>("session/set_config_option", {
      sessionId: this.session!.sessionId,
      configId: "model",
      value: model,
    });
    if (Array.isArray(result.configOptions))
      this.session!.configOptions = result.configOptions;
    if (this.current() !== model)
      throw new Error("DeepSeek Harness 未确认采用所选模型。");
  }
  async models() {
    await this.open(undefined, true);
    const original = this.current(),
      values = this.values("model"),
      data: Value[] = [];
    try {
      for (const m of values) {
        if (text(m.value) !== this.current() && values.length <= 24)
          await this.select(text(m.value));
        data.push({
          model: m.value,
          displayName: m.name || m.value,
          isDefault: m.value === original,
          supportsSpeed: false,
          ...(m.value === this.current()
            ? {
                supportedReasoningEfforts: this.values("thought_level")
                  .filter((e) => !text(e.value).startsWith("__"))
                  .map((e) => ({
                    reasoningEffort: e.value,
                    displayName: e.name || e.value,
                  })),
              }
            : {}),
        });
      }
    } finally {
      if (original && this.current() !== original) await this.select(original);
    }
    return { data, nextCursor: null };
  }
  async configuration(cwd?: string, model?: string) {
    await this.open(cwd, true);
    const original = this.current();
    if (
      model &&
      model !== original &&
      this.values("model").some((m) => m.value === model)
    )
      await this.select(model);
    const value = model || this.current(),
      route = dshRoute(value, dshRoute(original).provider);
    return {
      model: value,
      model_provider: route.provider,
      model_reasoning_effort:
        value === this.current() ? (this.effort() ?? null) : null,
      service_tier: null,
    };
  }
  private async disconnect() {
    const rpc = this.rpc,
      session = this.session;
    this.rpc = null;
    this.session = null;
    if (rpc) {
      try {
        if (session?.sessionId)
          await rpc.request(
            "session/close",
            { sessionId: session.sessionId },
            10000,
          );
      } finally {
        await rpc.close();
        if (this.launchScratch)
          await rm(this.launchScratch, { recursive: true, force: true });
        this.launchScratch = "";
      }
    }
  }
  async close() {
    await this.disconnect();
    if (this.scratch) await rm(this.scratch, { recursive: true, force: true });
    this.scratch = "";
  }
}
