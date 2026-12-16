import type {
  CommandResult,
  DesktopAPI,
  Reply,
  WorkspaceTrustRequest,
} from "./contracts.ts";

/** One shared interaction for every command, including callers outside the main chat view. */
export function createWorkspaceConsentClient(
  original: DesktopAPI,
  ask: (request: WorkspaceTrustRequest) => Promise<boolean>,
) {
  let closed = false;
  const pending = new Map<string, Promise<Reply<CommandResult>>>();
  const questions = new Map<string, Promise<boolean>>();
  let cancel!: () => void;
  const stopped = new Promise<false>((resolve) => {
    cancel = () => resolve(false);
  });
  const client: DesktopAPI = {
    ...original,
    get platform() {
      return original.platform;
    },
    async send(command) {
      const reply = await original.send(command);
      if (!reply.ok || !reply.value.workspaceTrust) return reply;
      const request = reply.value.workspaceTrust;
      let answer = pending.get(request.id);
      if (!answer) {
        answer = (async () => {
          const key = JSON.stringify([
            request.toolId,
            request.cwd,
            request.directories,
          ]);
          let question = questions.get(key);
          if (!question && !closed) {
            question = Promise.race([
              Promise.resolve().then(() => ask(request)),
              stopped,
            ]);
            questions.set(key, question);
            void question.finally(() => questions.delete(key)).catch(() => {});
          }
          let accepted = false;
          try {
            accepted = !closed && !!question && (await question);
          } catch (error) {
            await original.send({
              type: "workspace.trust.respond",
              requestId: request.id,
              accept: false,
            });
            throw error;
          }
          const result = await original.send({
            type: "workspace.trust.respond",
            requestId: request.id,
            accept: !closed && accepted,
          });
          if (result.ok && result.value.workspaceCancelled)
            return { ok: false as const, error: "", cancelled: true };
          if (result.ok && result.value.workspaceTrust)
            return {
              ok: false as const,
              error: "工作范围已变化，请重新发起操作。",
            };
          return result;
        })();
        pending.set(request.id, answer);
        void answer.finally(() => pending.delete(request.id)).catch(() => {});
      }
      return answer;
    },
  };
  return {
    client,
    close: () => {
      closed = true;
      cancel();
    },
  };
}
