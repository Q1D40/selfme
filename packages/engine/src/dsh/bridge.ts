import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { z } from "zod";

const schema = z
  .object({
    sessionId: z.string().min(1).max(200),
    preset: z.string().min(1).max(120),
    sandbox: z.enum(["read-only", "workspace-write", "danger-full-access"]),
    approval: z.enum(["ask", "never"]),
    roots: z.array(z.string().max(16000)).max(100),
    options: z
      .array(
        z.object({
          value: z.string().min(1).max(120),
          name: z.string().max(500),
        }),
      )
      .max(100),
  })
  .strict();
export type DshPolicy = z.infer<typeof schema>;

/** The SDK does not expose restored permission snapshots. A launch-only plugin
 * projects public native services, without inspecting settings or credential files. */
export const DSH_BRIDGE_SOURCE = String.raw`
export const name = 'selfme-native-status';
export const inject = ['agents', 'sandboxPolicy', 'approval', 'permissionPresets'];
export function apply(ctx, config) {
  const wanted = config.sessionId;
  let chain = Promise.resolve();
  const publish = (session) => {
    if (session.id !== wanted) return Promise.resolve();
    const policy = ctx.sandboxPolicy.resolve({ session });
    const data = {
      sessionId: session.id,
      preset: ctx.permissionPresets.current(session),
      sandbox: policy.mode,
      approval: ctx.approval.overrideOf(session) ?? ctx.approval.config.policy ?? 'ask',
      roots: policy.additionalWritableRoots ? Array.from(policy.additionalWritableRoots) : [],
      options: ctx.permissionPresets.catalog().options.map(o => ({ value:o.value, name:o.name })),
    };
    const operation = chain.catch(() => {}).then(async () => {
      const response = await fetch(config.endpoint, {
        method:'POST', headers:{'content-type':'application/json',authorization:'Bearer '+config.token},
        body:JSON.stringify(data), signal:AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error('SelfMe native status was not acknowledged');
    });
    chain = operation;
    return operation;
  };
  ctx.on('agent/created', ({agent}) => publish(agent.session));
  ctx.on('session/event', (session,event) => {
    if (session.id === wanted && ['permission/preset','sandbox/mode','approval/policy','command/done'].includes(event.type))
      queueMicrotask(() => { void publish(session).catch(() => {}); });
  });
}
`;

/** Private loopback channel. It accepts only policy facts for one owned session. */
export class DshPolicyBridge {
  private server: Server | null = null;
  private closed = false;
  readonly token = randomBytes(32).toString("hex");
  endpoint = "";
  value: DshPolicy | null = null;
  revision = 0;
  constructor(readonly sessionId: string) {}
  async start() {
    const server = createServer(async (request, response) => {
      if (
        this.closed ||
        request.url !== "/native-status" ||
        request.method !== "POST" ||
        request.headers.authorization !== `Bearer ${this.token}`
      ) {
        response.writeHead(403);
        response.end();
        return;
      }
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of request) {
          size += chunk.length;
          if (size > 64000) throw new Error("Policy payload too large");
          chunks.push(chunk);
        }
        const value = schema.parse(
          JSON.parse(Buffer.concat(chunks).toString("utf8")),
        );
        if (value.sessionId !== this.sessionId)
          throw new Error("Unowned session");
        this.value = value;
        this.revision++;
        response.writeHead(204);
        response.end();
      } catch {
        response.writeHead(400);
        response.end();
      }
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("SelfMe 原生状态连接未启动。");
    this.endpoint = `http://127.0.0.1:${address.port}/native-status`;
  }
  async wait(predicate: (value: DshPolicy) => boolean = () => true) {
    const end = Date.now() + 6000;
    while (!this.closed && (!this.value || !predicate(this.value))) {
      if (Date.now() > end)
        throw new Error("DeepSeek Harness 未返回可核实的原生权限状态。");
      await new Promise((r) => setTimeout(r, 15));
    }
    if (this.closed || !this.value)
      throw new Error("DeepSeek Harness 状态连接已关闭。");
    return this.value;
  }
  async close() {
    this.closed = true;
    const server = this.server;
    this.server = null;
    if (server)
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
  }
}
