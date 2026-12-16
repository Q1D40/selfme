import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  ApiFixture,
  ApiRequestEvidence,
} from "../../contracts/src/api-workflow.ts";

type FixtureCase = ApiFixture["cases"][number];

/** Host-owned fixture. Only requests actually received here become evidence. */
export async function openLocalApiFixture() {
  let active: { plan: FixtureCase; observed: ApiRequestEvidence[] } | undefined;
  const server = createServer((incoming, response) => {
    const current = active;
    if (!current) {
      response.writeHead(409).end();
      return;
    }
    const method = incoming.method ?? "";
    const expected = current.plan.requests[current.observed.length];
    if (
      !expected ||
      expected.method !== method ||
      expected.path !== incoming.url ||
      current.observed.at(-1)?.result === "pending"
    ) {
      // Never copy unexpected targets, parameters, or headers into the product's records.
      if (current.observed.length <= current.plan.requests.length)
        current.observed.push({ method, result: "unexpected" });
      response.writeHead(409).end();
      return;
    }
    const entry: ApiRequestEvidence = {
      method,
      path: expected.path,
      result: "pending",
    };
    current.observed.push(entry);
    response.once("close", () => {
      if (entry.result === "pending") entry.result = "cancelled";
    });
    if (expected.result.kind === "timeout") return;
    const { status, json } = expected.result;
    response.once("finish", () =>
      Object.assign(entry, { result: "response", status }),
    );
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(method === "HEAD" ? undefined : JSON.stringify(json));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    begin(plan: FixtureCase) {
      const observed: ApiRequestEvidence[] = [];
      active = { plan, observed };
      return () => {
        active = undefined;
        return {
          requests: observed.map((entry) => ({ ...entry })),
          matched:
            observed.length === plan.requests.length &&
            plan.requests.every((request, index) => {
              const actual = observed[index];
              if (
                actual.path !== request.path ||
                actual.method !== request.method
              )
                return false;
              return request.result.kind === "timeout"
                ? actual.result === "cancelled"
                : actual.result === "response" &&
                    actual.status === request.result.status;
            }),
        };
      };
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
