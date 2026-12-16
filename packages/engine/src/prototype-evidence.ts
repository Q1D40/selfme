import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  chromium,
  type Browser,
  type Locator,
  type Page,
} from "playwright-core";
import type { BrowserCall } from "../../contracts/src/browser.ts";
import type {
  PrototypeCase,
  PrototypeReceipt,
  PrototypeStep,
} from "../../contracts/src/prototype-workflow.ts";
import { previewAssetRoute, routePreviewProbe } from "./preview-probe.ts";
import { workflowFile, workflowFingerprint } from "./workflow-evidence.ts";
import {
  denyDirectBrowserTraffic,
  publicWalkthroughURL,
  routePublicWalkthrough,
} from "./public-walkthrough.ts";
import type { requestPublic } from "./public-http.ts";
import { localAppBrowserProxy } from "./local-app-browser.ts";

type CaseReceipt = PrototypeReceipt["cases"][number];
type StepReceipt = CaseReceipt["steps"][number];
type Locate = (
  page: Page,
  target: NonNullable<BrowserCall["target"]>,
) => Locator;
const origin = "http://selfme-prototype.test";
const operationTimeout = 2500;
const buildBudget = 24 * 1024 * 1024;
type WalkthroughInput = {
  cases: PrototypeCase[];
  active: () => boolean;
  executablePath?: string;
  locate: Locate;
  english: boolean;
  observe?: (input: {
    page: Page;
    locate: Locate;
    caseIndex: number;
    stepIndex: number;
    moment: "before" | "after";
    signal: AbortSignal;
    settle?: () => Promise<void>;
  }) => Promise<void>;
};
type LocalAssets = Map<string, Awaited<ReturnType<typeof workflowFile>>>;
type WalkthroughSource =
  | { entryUrl: string; assets: LocalAssets }
  | { entry: URL; locale: string; load?: typeof requestPublic }
  | { localEntry: URL; readOnly: boolean };
const visibleText = (value: string) =>
  value
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();

function describeStep(step: PrototypeStep): Omit<StepReceipt, "result"> {
  if (step.action === "expect_text")
    return { action: step.action, expected: step.text };
  const target =
    step.target.name ||
    step.target.label ||
    step.target.text ||
    step.target.testId ||
    step.target.id ||
    step.target.role;
  return {
    action: step.action,
    target,
    ...((step.action === "expect_value" || step.action === "select") && {
      expected: step.value,
    }),
    ...(step.action === "press" && { expected: step.key }),
  };
}

async function operate(
  page: Page,
  locate: Locate,
  step: PrototypeStep,
  signal: AbortSignal,
  timeout: number,
) {
  const options = { timeout, signal };
  if (step.action === "expect_text") {
    const match = step.target
      ? locate(page, step.target)
      : page
          .getByText(step.text, { exact: !step.contains })
          .filter({ visible: true })
          .first();
    await match.waitFor({ ...options, state: "visible" });
    const expected = visibleText(step.text);
    const matches = (observed: string) =>
      step.contains ? observed.includes(expected) : observed === expected;
    const end = Date.now() + timeout;
    let observed = visibleText(await match.innerText(options));
    while (!matches(observed) && Date.now() < end) {
      await delay(40, undefined, { signal });
      observed = visibleText(await match.innerText(options));
    }
    return { passed: matches(observed), observed };
  }
  const target = locate(page, step.target);
  switch (step.action) {
    case "click":
      await target.click(options);
      break;
    case "fill":
      await target.fill(step.value, options);
      break;
    case "select":
      await target.selectOption({ label: step.value }, options);
      break;
    case "press":
      await target.press(step.key, options);
      break;
    case "expect_value": {
      await target.waitFor({ ...options, state: "visible" });
      const end = Date.now() + timeout;
      let actual = await target.inputValue(options);
      while (actual !== step.value && Date.now() < end) {
        await delay(40, undefined, { signal });
        actual = await target.inputValue(options);
      }
      return { passed: actual === step.value, observed: actual };
    }
  }
  return { passed: true };
}

/** Runs the exact captured build. Browser requests can only read the selected local assets. */
export async function verifyPrototype(
  input: WalkthroughInput & {
    cwd: string;
    entry: string;
    helpers: string[];
  },
) {
  const say = (zh: string, en: string) => (input.english ? en : zh);
  const entry = await workflowFile(input.cwd, input.entry);
  if (!/\.html?$/i.test(entry.evidence.path))
    throw Error(
      say(
        "请选择已登记的 HTML 原型入口。",
        "Choose a registered HTML prototype entry.",
      ),
    );
  const directory = path.posix.dirname(entry.evidence.path);
  const assets = new Map([
    [previewAssetRoute(directory, entry.evidence.path), entry],
  ]);
  let bytes = entry.data.length;
  for (const helper of input.helpers) {
    const file = await workflowFile(input.cwd, helper);
    const url = previewAssetRoute(directory, file.evidence.path);
    if (assets.has(url))
      throw Error(
        say(
          "入口和原型资源需要分别提供，每个文件只列一次。",
          "List each asset once, separately from the entry.",
        ),
      );
    bytes += file.data.length;
    if (bytes > buildBudget)
      throw Error(
        say(
          "待核对的原型文件合计超过 24 MB。",
          "The prototype files exceed 24 MB combined.",
        ),
      );
    assets.set(url, file);
  }
  const files = [...assets.values()].map((file) => file.evidence);
  const entryUrl = new URL(
    previewAssetRoute(directory, entry.evidence.path),
    origin,
  ).href;
  const result = await exerciseCases(input, { entryUrl, assets });
  let changed: string | undefined;
  for (const file of files) {
    const latest = await workflowFingerprint(input.cwd, file.path).catch(
      () => null,
    );
    if (latest?.evidence.digest !== file.digest) {
      changed = file.path;
      break;
    }
  }
  return { files, cases: result.cases, browser: result.browser, changed };
}

export function verifyPublicProduct(
  input: WalkthroughInput & {
    url: string;
    locale?: string;
    load?: typeof requestPublic;
  },
) {
  const entry = publicWalkthroughURL(input.url);
  if (!entry)
    throw Error(
      input.english
        ? "Provide a public HTTP or HTTPS product URL."
        : "请提供可公开访问的网页地址。",
    );
  return exerciseCases(input, {
    entry,
    locale: input.locale ?? (input.english ? "en-US" : "zh-CN"),
    load: input.load,
  });
}

export function verifyLocalApp(
  input: WalkthroughInput & { url: URL; readOnly?: boolean },
) {
  return exerciseCases(input, {
    localEntry: input.url,
    readOnly: input.readOnly === true,
  });
}

async function exerciseCases(
  input: WalkthroughInput,
  source: WalkthroughSource,
) {
  const say = (zh: string, en: string) => (input.english ? en : zh);
  const remote = "entry" in source ? source : undefined;
  const local = "localEntry" in source ? source : undefined;
  const cases: CaseReceipt[] = input.cases.map((scenario) => ({
    title: scenario.title,
    viewport:
      scenario.viewport === "phone"
        ? { width: 390, height: 844 }
        : { width: 1280, height: 800 },
    result: "unrun",
    steps: [],
  }));
  const controller = new AbortController();
  const deadline = Date.now() + (remote ? 120_000 : 60_000);
  let browser: Browser | undefined;
  let browserVersion: string | undefined;
  let address: string | undefined;
  let deny: Awaited<ReturnType<typeof denyDirectBrowserTraffic>> | undefined;
  const ensureActive = () => {
    if (!input.active())
      throw Error(say("本轮已暂停或结束。", "The current turn has stopped."));
    controller.signal.throwIfAborted();
  };
  const watch = setInterval(() => {
    if (input.active() && Date.now() < deadline) return;
    controller.abort();
    void browser?.close().catch(() => {});
  }, 100).unref();

  try {
    ensureActive();
    if (input.executablePath) {
      try {
        if (remote) deny = await denyDirectBrowserTraffic();
        if (local)
          deny = await localAppBrowserProxy(
            local.localEntry,
            controller.signal,
            local.readOnly,
          );
        browser = await chromium.launch({
          executablePath: input.executablePath,
          headless: true,
          chromiumSandbox: true,
          timeout: 12_000,
          ...(deny && {
            proxy: deny.proxy,
            args: [
              "--disable-quic",
              "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            ],
          }),
        });
        browserVersion = browser.version();
      } catch {
        for (const receipt of cases)
          receipt.reason = say(
            "本机浏览器未能启动。",
            "The local browser did not start.",
          );
      }
    } else {
      for (const receipt of cases)
        receipt.reason = say(
          "本机没有可用的 Chrome 或 Edge。",
          "Chrome or Edge is required for a browser walkthrough.",
        );
    }
    if (browser)
      for (const [index, scenario] of input.cases.entries()) {
        const receipt = cases[index];
        if (controller.signal.aborted || !browser.isConnected()) {
          receipt.reason = say(
            "核验中断，未开始此场景。",
            "The check stopped before this case ran.",
          );
          continue;
        }
        const context = await browser.newContext({
          viewport: receipt.viewport,
          isMobile: scenario.viewport === "phone",
          hasTouch: scenario.viewport === "phone",
          serviceWorkers: "block",
          acceptDownloads: false,
          ...(remote && { locale: remote.locale }),
        });
        try {
          ensureActive();
          const published =
            remote &&
            (await routePublicWalkthrough(context, {
              entry: remote.entry,
              language: remote.locale,
              signal: controller.signal,
              load: remote.load,
            }));
          const blocked =
            "assets" in source
              ? await routePreviewProbe(context, origin, source.assets)
              : undefined;
          let external = false;
          let localWrite = false;
          if (local) {
            await context.routeWebSocket("**/*", (socket) => {
              external = true;
              return socket.close();
            });
            await context.route("**/*", (route) => {
              const request = route.request();
              if (
                URL.parse(request.url())?.origin !== local.localEntry.origin
              ) {
                external = true;
                return route.abort();
              }
              if (
                local.readOnly &&
                !["GET", "HEAD", "OPTIONS"].includes(request.method())
              ) {
                localWrite = true;
                return route.abort();
              }
              return route.continue();
            });
          }
          const page = await context.newPage();
          if (published || local)
            context.on("page", (popup) => {
              if (popup !== page) void popup.close().catch(() => {});
            });
          const entryUrl =
            published?.url ??
            local?.localEntry.href ??
            ("entryUrl" in source ? source.entryUrl : "");
          const response = await page.goto(entryUrl, {
            timeout: published ? 45000 : 6000,
            waitUntil: "domcontentloaded",
            signal: controller.signal,
          });
          if (!response?.ok()) throw Error("entry");
          if (published) address = publicWalkthroughURL(page.url())?.href;
          receipt.result = "passed";
          for (const [stepIndex, step] of scenario.steps.entries()) {
            ensureActive();
            const description = describeStep(step);
            try {
              const observation = {
                page,
                locate: input.locate,
                caseIndex: index,
                stepIndex,
                signal: controller.signal,
                settle: published?.settle,
              };
              await input.observe?.({ ...observation, moment: "before" });
              const timeout = published
                ? stepIndex === 0
                  ? 35000
                  : 15000
                : operationTimeout;
              const result = await operate(
                page,
                input.locate,
                step,
                controller.signal,
                timeout,
              );
              if (result.passed)
                await input.observe?.({ ...observation, moment: "after" });
              receipt.steps.push({
                ...description,
                result: result.passed ? "passed" : "failed",
                ...(result.observed !== undefined && {
                  observed: result.observed.slice(0, 1000),
                }),
              });
              if (result.passed) continue;
            } catch {
              receipt.steps.push({ ...description, result: "failed" });
            }
            receipt.result = "failed";
            break;
          }
          if (blocked && page.url() && new URL(page.url()).origin !== origin)
            blocked.add("external");
          if (blocked?.size) {
            receipt.result = "unrun";
            receipt.reason = blocked.has("external")
              ? say(
                  "页面需要外部请求，请使用隔离的模拟数据后再测。",
                  "Use isolated sample data to replace external requests before retesting.",
                )
              : say(
                  "原型缺少核验所需的文件",
                  "Some files needed by the prototype were not included",
                ) +
                " · " +
                [...blocked].slice(0, 4).join(", ");
          }
          if (
            published &&
            (published.blocked.size ||
              !address ||
              new URL(page.url()).origin !== published.origin)
          ) {
            receipt.result = "unrun";
            receipt.reason = published.blocked.has("write")
              ? say(
                  "页面尝试提交数据。本次公开网页核验仅操作浏览器内的内容。",
                  "The page attempted to submit data. This public walkthrough only operates on content in the browser.",
                )
              : say(
                  "操作离开了本次核验的网页。",
                  "The operation left the page being verified.",
                );
          }
          if (
            local &&
            (external ||
              localWrite ||
              URL.parse(page.url())?.origin !== local.localEntry.origin)
          ) {
            receipt.result = "unrun";
            receipt.reason = localWrite
              ? say(
                  "重启后的回查需要读取已保存的数据。本次操作尝试重新写入。",
                  "The restart check must read existing data. This path attempted a new write.",
                )
              : say(
                  "此路径依赖核验服务以外的连接，请改用隔离的本地测试数据。",
                  "This path needs a connection outside the checked service. Use isolated local test data.",
                );
          }
        } catch {
          receipt.result = "unrun";
          receipt.reason = remote
            ? say(
                "未能从提供的网址加载可操作的网页。",
                "Could not load an interactive page at the supplied URL.",
              )
            : local
              ? say(
                  "未能从应用入口加载可操作页面。",
                  "Could not load an interactive page at the app entry.",
                )
              : say(
                  "未能从原型入口完成实测。",
                  "The case could not run from the prototype entry.",
                );
        } finally {
          await context.close().catch(() => {});
        }
      }
  } finally {
    clearInterval(watch);
    controller.abort();
    await browser?.close().catch(() => {});
    await deny?.close();
  }
  if (!input.active())
    throw Error(say("本轮已暂停或结束。", "The current turn has stopped."));

  return { cases, browser: browserVersion, address };
}
