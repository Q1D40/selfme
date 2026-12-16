import path from "node:path";
import { writeFile } from "node:fs/promises";

/** The ordinary Web profile owns the user's routes and agent presets. Only its
 * transport is exchanged for a process-local SDK/ACP transport; no config is
 * extracted from, copied between, or saved into native profiles. */
export const DSH_SURFACE_SOURCE = String.raw`
export const name = 'selfme-native-surface';
export const inject = ['agents', 'agentDefaultModel', 'agentPresets'];
export function apply(ctx, config) {
  ctx.on('agent/created', async ({agent}) => {
    if (config.sessionId && agent.session.id !== config.sessionId) return;
    // ACP omits an override so the same native default as Web is selected.
    if (!agent.model.current())
      agent.model.select(ctx.agentDefaultModel.currentSelection());
    // SDK and ACP do not invoke the Web controller's preset setup. Creation
    // listeners are awaited by the native registry before queued work starts.
    if (ctx.agentPresets.composedPreset(agent.ctx) === undefined) {
      const recorded = ctx.agentPresets.presetForSession(agent.session);
      const preset = await ctx.agentPresets.mount(agent.ctx, recorded ?? undefined);
      if (recorded === null)
        agent.session.append('agent-preset/selected', {agentPreset:preset.id});
    }
  });
}
`;

export async function dshSurface(
  scratch: string,
  transport: "sdk" | "acp",
  sessionId?: string,
): Promise<Record<string, unknown>[]> {
  const plugin = path.join(scratch, "native-surface.mjs");
  await writeFile(plugin, DSH_SURFACE_SOURCE, { mode: 0o600 });
  const common: Record<string, unknown>[] = [
    { id: "web-startup", disabled: true },
    { id: "webserver", disabled: true },
    { id: "web-runtime", disabled: true },
    // Web's remote-event waterfall waits for a browser even without a server.
    // SDK owns the question/approval answerers in this invocation instead.
    { id: "api-remotes", disabled: true },
    { id: "modules", disabled: true },
    { id: "client-hmr", disabled: true },
    { id: "cordis-client-runner", disabled: true },
    { id: "connection", disabled: true },
    { id: "hmr", disabled: true },
    { id: "session-title-llm", disabled: true },
    ...(transport === "acp"
      ? [{ id: "schedule", disabled: true }]
      : [
          { id: "schedule", inject: ["sdkSessionActivation"] },
          // Keep the same headless connection service as the native SDK,
          // without the Web startup's HTTP authority expressions.
          { id: "connection", disabled: false, inject: [], config: {} },
        ]),
    {
      insert: [
        {
          id: "selfme-native-surface",
          name: plugin,
          config: { transport, ...(sessionId ? { sessionId } : {}) },
        },
        ...(transport === "sdk"
          ? [
              {
                id: "sdk-app-startup",
                name: "@deepseek-ai/dsh-sdk-app",
                config: { profile: "web" },
              },
              {
                id: "sdk-jsonrpc-server",
                name: "@deepseek-ai/dsh-sdk-jsonrpc-server",
                inject: ["sdkAppStartup", "loader"],
                config: { maxTokensAsSuccess: true },
              },
            ]
          : [
              { id: "acp-app-startup", name: "@deepseek-ai/dsh-acp-app" },
              {
                id: "acp",
                name: "@deepseek-ai/dsh-acp",
                inject: ["acpAppStartup"],
                config: {},
              },
            ]),
      ],
    },
  ];
  return common;
}
