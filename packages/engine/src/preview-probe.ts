import path from "node:path";
import type { BrowserContext } from "playwright-core";
import { previewContentType } from "./resources.ts";
import type { WorkflowEvidence } from "../../contracts/src/workbench-workflow.ts";

export function previewAssetRoute(directory: string, file: string) {
  const relative = path.posix.relative(directory, file);
  if (
    !relative ||
    relative.split("/").some((segment) => segment.startsWith("."))
  )
    throw Error("核验资源必须位于预览入口所在目录内。");
  return "/" + relative.split("/").map(encodeURIComponent).join("/");
}

/** Serve only the captured files to a fresh browser context; no outgoing network or submissions. */
export async function routePreviewProbe(
  context: BrowserContext,
  origin: string,
  assets: ReadonlyMap<string, { data: Buffer; evidence: WorkflowEvidence }>,
) {
  const blocked = new Set<string>();
  await context.routeWebSocket("**/*", (socket) => {
    blocked.add("external");
    return socket.close();
  });
  await context.route("**/*", async (route) => {
    const address = new URL(route.request().url());
    const method = route.request().method();
    if (address.origin !== origin || (method !== "GET" && method !== "HEAD")) {
      blocked.add("external");
      return route.abort();
    }
    const filename = address.pathname.endsWith("/")
      ? address.pathname + "index.html"
      : address.pathname;
    const file = assets.get(filename);
    if (!file) {
      if (filename !== "/favicon.ico") blocked.add(filename);
      return route.fulfill({ status: 404 });
    }
    return route.fulfill({
      body: method === "HEAD" ? "" : file.data,
      contentType: previewContentType(file.evidence.path),
    });
  });
  return blocked;
}
