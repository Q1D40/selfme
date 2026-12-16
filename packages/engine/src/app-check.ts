import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import {
  appCheckSchema,
  type AppCheckReceipt,
} from "../../contracts/src/app-workflow.ts";
import {
  apiCheckSchema,
  apiFixtureSchema,
  type ApiFixture,
} from "../../contracts/src/api-workflow.ts";
import type { PrototypeCase } from "../../contracts/src/prototype-workflow.ts";
import type { BrowserService } from "./browser.ts";
import { workflowFile, workflowFingerprint } from "./workflow-evidence.ts";
import { openLocalApiFixture } from "./local-api-fixture.ts";

type Input = {
  cwd: string;
  capabilityRoot?: string;
  manifest: string;
  test: BrowserService["testLocalApp"];
  active: () => boolean;
  english: boolean;
  integration?: boolean;
};
const connectionSchema = z.object({
  port: z.number().int().min(1024).max(65535),
  pid: z.number().int().positive(),
  node: z.string().regex(/^\d+\.\d+\.\d+$/),
  platform: z.string().regex(/^[a-z]+-[a-z0-9]+$/),
});
const budget = 24 * 1024 * 1024;
const localPath = (value: string) =>
  value
    .split("/")
    .every(
      (part) =>
        part &&
        !part.startsWith(".") &&
        !/[\\:\u0000-\u001f]/u.test(part) &&
        part.toLowerCase() !== "node_modules",
    );

export const appCheckFormat = {
  format: z.toJSONSchema(appCheckSchema, { target: "draft-7" }),
  runtime:
    "Node.js 24+. Use files from the delivered source folder, with a normal Node JS entry. The app must start without installing dependencies during the check. Bind the HTTP listener using HOST=127.0.0.1 and PORT=0 when specified (0 requests a free port). Use DATA_DIR when set for private test writes. The runner uses a temporary source copy, a private data directory and isolated browser sessions.",
  fields: {
    root: "The delivered source directory, relative to the current project (use . for the working directory).",
    entry:
      "The .mjs, .cjs or .js entry, relative to root. Include it in files.",
    guide:
      "A Markdown startup and retest guide, relative to root. Give the ordinary working-directory and start command, data location, requirements and tests.",
    files:
      "List all runtime source and assets relative to root. No secrets, hidden files or dependency folders.",
    path: "HTTP path inside the service, e.g. /.",
    scenario:
      "A real user path with observed results. Use actual role/name or labels and assert visible results before and after each decisive operation. For select, value is the exact visible option label. For a calculated due date assert the actual date using an independently computed expected value, with the app's calendar and time zone. Use phone viewport for mobile layouts.",
    afterRestart:
      "When state should persist, read it again after the test server has restarted and a fresh browser session connects. The browser uses read-only HTTP requests for this check. Search by the same book or record identifier for the lending sample.",
  },
};

export const apiCheckFormat = {
  format: z.toJSONSchema(apiCheckSchema, { target: "draft-7" }),
  fixtureFormat: z.toJSONSchema(apiFixtureSchema, { target: "draft-7" }),
  runtime:
    appCheckFormat.runtime +
    " For this check SelfMe passes SELFME_TEST_API_URL, a loopback origin with no trailing slash. Your app backend must use that origin in the isolated check. Keep the real deployment URL and credentials configurable separately.",
  fields: {
    ...appCheckFormat.fields,
    contract:
      "A copy of the API contract, relative to root. Reference the original in the startup guide.",
    fixture:
      "The read-only HTTP fixture JSON, relative to root. For the sample copy the supplied fixture unchanged. For other integrations use synthetic data that matches the contract.",
    cases:
      "Pair each fixtureCase id with a browser scenario that makes the declared requests in order and checks the user-visible results. A timeout fixture holds the connection open until the app's own deadline cancels it. Use a client deadline under one second for the retry case. Assert the timeout before invoking the retry. The recorded result must include actual requests received by the fixture as well as matching UI outcomes.",
  },
};

export async function prepareAppCheck(input: Input) {
  const say = (zh: string, en: string) => (input.english ? en : zh);
  const cwd = await realpath(input.cwd);
  const manifest = await workflowFile(cwd, input.manifest, 256 * 1024);
  const content = JSON.parse(manifest.data.toString("utf8"));
  const parsed = input.integration
    ? apiCheckSchema.safeParse(content)
    : appCheckSchema.safeParse(content);
  if (!parsed.success)
    throw Error(
      say("应用核验清单格式不符。", "The app check manifest is invalid.") +
        " " +
        parsed.error.issues
          .map((issue) => issue.path.join("."))
          .slice(0, 5)
          .join(", "),
    );
  const spec = parsed.data;
  const integration = "fixture" in spec ? spec : undefined;
  const supporting = integration
    ? [integration.contract, integration.fixture]
    : [];
  if (
    (spec.root !== "." && !localPath(spec.root)) ||
    ![spec.entry, spec.guide, ...spec.files, ...supporting].every(localPath) ||
    !spec.files.includes(spec.entry) ||
    new Set(spec.files.map((file) => file.toLowerCase())).size !==
      spec.files.length ||
    !/\.(?:mjs|cjs|js)$/i.test(spec.entry) ||
    !/\.md$/i.test(spec.guide)
  )
    throw Error(
      say(
        "请提供同一交付目录内的源码、启动入口和 Markdown 启动说明。",
        "Provide source, the Node entry, and a Markdown startup guide in the same delivered folder.",
      ),
    );
  const sources = new Map<string, Awaited<ReturnType<typeof workflowFile>>>();
  let bytes = 0;
  for (const file of new Set([spec.guide, ...spec.files, ...supporting])) {
    const relative = path.posix.join(spec.root, file);
    const source = await workflowFile(cwd, relative, budget);
    bytes += source.data.length;
    if (source.evidence.path !== relative || bytes > budget)
      throw Error(
        say(
          "源码核验需要目录内的原文件，文件合计不得超过 24 MB。",
          "Use actual files in the delivered folder, up to 24 MB combined.",
        ),
      );
    sources.set(file, source);
  }
  let fixturePlan: ApiFixture | undefined;
  if (integration) {
    const configured = sources.get(integration.fixture)!.data;
    if (configured.length > 256 * 1024)
      throw Error(
        say("接口测试数据超过 256 KB。", "The HTTP fixture exceeds 256 KB."),
      );
    const fixture = apiFixtureSchema.safeParse(
      JSON.parse(configured.toString("utf8")),
    );
    if (
      !fixture.success ||
      integration.cases.some(
        (item) =>
          !fixture.data.cases.some((plan) => plan.id === item.fixtureCase),
      )
    )
      throw Error(
        say(
          "接口测试数据格式有误，或缺少清单中引用的用例。",
          "The HTTP fixture is invalid or missing a referenced case.",
        ),
      );
    fixturePlan = fixture.data;
  }
  const files = [
    manifest.evidence,
    ...[...sources.values()].map((source) => source.evidence),
  ];
  const runner = await realpath(
    path.join(
      input.capabilityRoot ?? path.resolve("resources/capabilities"),
      "plugins",
      "quality-delivery",
      "scripts",
      "observe-app.mjs",
    ),
  );
  if (!input.active()) throw Error(say("本轮已结束。", "This turn has ended."));
  const dir = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-app-check-")),
  );
  const signal = (name: string) =>
    writeFile(path.join(dir, name), "", { flag: "wx", mode: 0o600 }).catch(
      () => {},
    );
  const read = async (name: string): Promise<unknown> =>
    readFile(path.join(dir, name + ".json"), "utf8").then(
      (body) => JSON.parse(body),
      () => undefined,
    );
  const launchDeadline = Date.now() + 180_000;
  let started = false;
  let apiFixture: Awaited<ReturnType<typeof openLocalApiFixture>> | undefined;
  try {
    await mkdir(path.join(dir, "data"), { mode: 0o700 });
    for (const [file, source] of sources) {
      const destination = path.join(dir, "source", file);
      await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
      await writeFile(destination, source.data, { flag: "wx", mode: 0o600 });
    }
    if (fixturePlan) apiFixture = await openLocalApiFixture();
    await writeFile(
      path.join(dir, "plan.json"),
      JSON.stringify({
        entry: spec.entry,
        ...(apiFixture && { apiOrigin: apiFixture.url }),
      }),
      { flag: "wx", mode: 0o600 },
    );
  } catch (error) {
    await apiFixture?.close();
    await rm(dir, { recursive: true, force: true });
    throw error;
  }

  async function waitForService(phase: number) {
    const deadline = phase === 1 ? launchDeadline : Date.now() + 18_000;
    while (input.active() && Date.now() < deadline) {
      const candidate = connectionSchema.safeParse(
        await read("ready-" + phase),
      );
      if (candidate.success) {
        started = true;
        return candidate.data;
      }
      const failure = (await read("failure")) as
        { message?: unknown } | undefined;
      if (failure) {
        if (failure.message === "node-version")
          throw Error(
            say(
              "源码实测需要 Node.js 24 或更高版本。",
              "The source check needs Node.js 24 or later.",
            ),
          );
        throw Error(
          say(
            "应用未能从交付源码启动，请检查入口、依赖及 HOST、PORT 和 DATA_DIR 配置。",
            "The app could not start from its delivered source. Check the entry, dependencies and HOST, PORT, and DATA_DIR settings.",
          ),
        );
      }
      await wait(90);
    }
    throw Error(
      say(
        "等待应用启动超时或实测已中断。",
        "App startup timed out or the check was interrupted.",
      ),
    );
  }

  async function observe() {
    const receipt: AppCheckReceipt = {
      target: spec.target,
      root: spec.root,
      entry: spec.entry,
      guide: path.posix.join(spec.root, spec.guide),
      restart:
        "afterRestart" in spec && spec.afterRestart ? "unrun" : "not-requested",
      cases: [],
    };
    const scenarios: PrototypeCase[] =
      "scenario" in spec
        ? [spec.scenario]
        : spec.cases.map((item) => item.scenario);
    if ("afterRestart" in spec && spec.afterRestart)
      scenarios.push({
        ...spec.afterRestart,
        viewport: spec.scenario.viewport,
      });
    if (integration && fixturePlan)
      receipt.api = {
        service: fixturePlan.service,
        version: fixturePlan.version,
        cases: [],
        contract: path.posix.join(spec.root, integration.contract),
        fixture: path.posix.join(spec.root, integration.fixture),
      };
    let verificationError: string | undefined;
    try {
      const initial = await waitForService(1);
      const exercise = (
        scenario: PrototypeCase,
        port: number,
        readOnly = false,
      ) =>
        input.test({
          url: new URL(spec.path, "http://127.0.0.1:" + port),
          cases: [scenario],
          active: input.active,
          english: input.english,
          readOnly,
        });
      Object.assign(receipt, {
        node: initial.node,
        platform: initial.platform,
      });
      if (receipt.api && integration && fixturePlan && apiFixture) {
        for (const { scenario, fixtureCase } of integration.cases) {
          const endCase = apiFixture.begin(
            fixturePlan.cases.find((plan) => plan.id === fixtureCase)!,
          );
          const observed = await exercise(scenario, initial.port);
          const proof = endCase();
          const result = observed.cases[0];
          if (!proof.matched && result.result === "passed") {
            result.result = "failed";
            result.reason = say(
              "页面已显示预期结果，但测试服务收到的请求与用例不符。",
              "The UI matched, but the test service did not observe the expected calls.",
            );
          }
          receipt.browser ??= observed.browser;
          receipt.cases.push(result);
          receipt.api.cases.push({
            title: scenario.title,
            requests: proof.requests,
          });
        }
      } else {
        const first = await exercise(scenarios[0], initial.port);
        Object.assign(receipt, { browser: first.browser, cases: first.cases });
      }
      if (
        !integration &&
        scenarios[1] &&
        receipt.cases[0]?.result === "passed"
      ) {
        await signal("restart");
        const restarted = await waitForService(2);
        if (restarted.pid === initial.pid)
          throw Error(
            say(
              "未观察到新的应用进程。",
              "A new app process was not observed.",
            ),
          );
        const after = await exercise(scenarios[1], restarted.port, true);
        receipt.cases.push(...after.cases);
        receipt.restart = "observed";
      }
    } catch (error) {
      verificationError =
        error instanceof Error ? error.message : String(error);
    }
    for (const scenario of scenarios.slice(receipt.cases.length)) {
      receipt.cases.push({
        title: scenario.title,
        viewport:
          scenario.viewport === "phone"
            ? { width: 390, height: 844 }
            : { width: 1280, height: 800 },
        result: "unrun",
        steps: [],
        reason:
          verificationError ??
          say(
            "前面的操作未通过，本次没有继续重启核对。",
            "Earlier operations did not pass, so the restart check did not run.",
          ),
      });
    }
    let changed: string | undefined;
    for (const file of files) {
      if (
        (await workflowFingerprint(cwd, file.path).catch(() => null))?.evidence
          .digest === file.digest
      )
        continue;
      changed = file.path;
      break;
    }
    return { receipt, files, changed, verificationError };
  }
  return {
    argv: ["node", runner, dir],
    observe,
    dispose: async () => {
      await signal("stop");
      // Keep the exchange available until the runner has shut down its server.
      if (started)
        for (let i = 0; i < 25 && !(await read("stopped")); i++)
          await wait(100);
      await apiFixture?.close();
      await rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100,
      });
    },
  };
}
