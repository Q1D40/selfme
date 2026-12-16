// One-time approval for public, read-only QA in an isolated smoke-test workspace.
import type {
  PendingPrompt,
  WorkItem,
} from "../packages/contracts/src/contracts.ts";
import { browserCallSchema } from "../packages/contracts/src/browser.ts";
import { presentSchema } from "../packages/contracts/src/contracts.ts";
import { publicWebURL } from "../packages/engine/src/public-http.ts";
import {
  nativeToolInput,
  ownedToolName,
} from "../packages/contracts/src/tool-identity.ts";

function publicURL(value: string) {
  const url = URL.parse(value);
  return (
    !!url &&
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.hostname.includes(":") &&
    !/^(?:[\d.]+|localhost)$/.test(url.hostname) &&
    !/\.(?:local|localhost)$/.test(url.hostname)
  );
}

export function isPublicBrowserRead(input: unknown): boolean {
  const args = browserCallSchema.safeParse(input);
  return (
    args.success &&
    (!args.data.url || publicURL(args.data.url)) &&
    args.data.display !== "window" &&
    [
      "search",
      "open",
      "pages",
      "read",
      "scroll",
      "navigate",
      "wait",
      "status",
      "close",
    ].includes(args.data.operation)
  );
}

export function publicReadPrompt(
  p: PendingPrompt,
  sameRunItems: WorkItem[] = [],
): boolean {
  if (p.command) return false;
  const name = p.operation?.name ?? p.summary ?? "";
  if (p.operation?.kind === "web-read")
    return (
      p.operation.targets.length > 0 && p.operation.targets.every(publicURL)
    );
  if (
    p.operation?.kind === "tool" &&
    /^(?:WebSearch|web_search|GoogleSearch|SearchWeb)$/i.test(name)
  )
    return true;
  const tool = ownedToolName(name);
  if (tool === "selfme_web" && p.operation?.kind === "tool")
    return p.operation.targets.every((url) => !!publicWebURL(url));
  if (tool === "selfme_browser" || tool === "selfme_present") {
    const at = p.detail.indexOf("{");
    if (at < 0) return false;
    try {
      const raw = JSON.parse(p.detail.slice(at));
      let input = raw.rawInput ?? raw.arguments ?? raw.input;
      if (!input && typeof raw.toolCallId === "string") {
        const earlier = sameRunItems.find(
          (item) => item.turnId === p.turnId && item.id === raw.toolCallId,
        );
        if (earlier) {
          const details = JSON.parse(earlier.details);
          if (ownedToolName(details.tool) === tool)
            input = details.arguments ?? details.native?.rawInput;
        }
        if (
          !input &&
          raw.content?.length === 1 &&
          raw.content[0].content?.type === "text"
        ) {
          const value = raw.content[0].content.text.trim();
          if (value.startsWith("{")) input = JSON.parse(value);
        }
      }
      const args = nativeToolInput(input ?? raw, tool);
      if (tool === "selfme_present") {
        const result = presentSchema.safeParse(args);
        return (
          result.success &&
          result.data.items.every(
            (item) => item.kind === "web" && item.url && publicWebURL(item.url),
          )
        );
      }
      return isPublicBrowserRead(args);
    } catch {
      return false;
    }
  }
  return [
    "selfme_capabilities",
    "selfme_capability_read",
    "selfme_project_state",
    "selfme_context_read",
    "selfme_context_history",
    "selfme_context_source",
  ].includes(tool ?? "");
}
