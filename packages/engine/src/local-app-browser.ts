import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";

/** A browser proxy with exactly one upstream, owned by the CLI-launched check. */
export async function localAppBrowserProxy(
  entry: URL,
  signal: AbortSignal,
  readOnly: boolean,
) {
  if (
    entry.protocol !== "http:" ||
    entry.hostname !== "127.0.0.1" ||
    !entry.port ||
    entry.username ||
    entry.password
  )
    throw Error("Invalid local app listener.");
  let requests = 0,
    bytes = 0;
  const budget = 24 * 1024 * 1024;
  const methods = new Set(
    readOnly
      ? ["GET", "HEAD", "OPTIONS"]
      : ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  );
  const server = createServer((incoming, outgoing) => {
    const target = URL.parse(incoming.url ?? "");
    const method = incoming.method ?? "";
    if (
      target?.origin !== entry.origin ||
      target.username ||
      target.password ||
      !methods.has(method) ||
      signal.aborted ||
      ++requests > 160 ||
      bytes >= budget
    ) {
      outgoing.writeHead(403).end();
      return;
    }
    const headers: typeof incoming.headers = {
      ...incoming.headers,
      host: entry.host,
    };
    delete headers["proxy-authorization"];
    const upstream = request(
      entry.origin + target.pathname + target.search,
      {
        method,
        headers,
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        agent: false,
      },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        bound(response);
        response.pipe(outgoing);
      },
    );
    function bound(stream: NodeJS.ReadableStream) {
      stream.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > budget)
          upstream.destroy(Error("Local app request budget exceeded."));
      });
      stream.on("error", () => upstream.destroy());
    }
    bound(incoming);
    incoming.pipe(upstream);
    outgoing.on("close", () => upstream.destroy());
    upstream.on("error", () => {
      if (!outgoing.headersSent) outgoing.writeHead(502).end();
      else outgoing.destroy();
    });
  });
  server.on("connect", (_incoming, socket) => socket.destroy());
  server.on("upgrade", (_incoming, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    proxy: {
      server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      bypass: "<-loopback>",
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
