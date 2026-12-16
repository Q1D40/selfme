import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  readdir,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  agentSuiteSchema,
  caseTurns,
  evaluationEnvironment,
  stateMatches,
  type AgentToolCall,
  type ScenarioState,
} from "./agent-scenarios.ts";
import { z } from "zod";
import type { Store } from "./store.ts";
import { workflowFile } from "./workflow-evidence.ts";
import type {
  WorkflowEvaluation,
  WorkflowEvidence,
} from "../../contracts/src/workbench-workflow.ts";

const text = z.string().trim().min(1).max(4000);
const args = z.record(z.string(), z.json());
const message = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tool"), name: text, args }).strict(),
  z.object({ kind: z.literal("answer"), outcome: text, reply: text }).strict(),
  z.object({ kind: z.literal("error"), message: text }).strict(),
  z.object({ kind: z.literal("unavailable"), message: text }).strict(),
]);
type Measurement = {
  id: string;
  input: string;
  expected: string[];
  requiredTools: AgentToolCall[];
  calls: AgentToolCall[];
  turns?: {
    input: string;
    expected: string[];
    outcome?: string;
    reply?: string;
    calls: AgentToolCall[];
    environment: ScenarioState;
    expectedState?: ScenarioState;
    reasons: string[];
  }[];
  outcome?: string;
  reply?: string;
  reasons: string[];
  state: "passed" | "failed" | "unrun";
};
type Receipt = {
  summary: WorkflowEvaluation;
  inputs: WorkflowEvidence[];
  report: WorkflowEvidence;
};
type Context = {
  store: Store;
  cwd: string;
  current: () => boolean;
  observing?: () => boolean;
  capabilityRoot?: string;
};
type Launch = {
  evaluationId: string;
  argv: string[];
  report: string;
  instruction: string;
};
const active = new Map<string, { key: string; launch: Launch }>();
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const stable = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(stable)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => [k, stable(v)]),
        )
      : value;
const fail = (zh: string, en: string, english: boolean) => (english ? en : zh);

// The host only exchanges data. The conversation CLI starts the project adapter with its normal permissions.
// A final report belongs to the assignment and can only be accepted after this observer has finished.
export async function prepareEvaluation(
  ctx: Context,
  assignment: string,
  step: string,
  suitePath: string,
  targets: string[],
  english: boolean,
) {
  const cwd = await realpath(ctx.cwd);
  const suite = await workflowFile(cwd, suitePath);
  if (suite.data.length > 256_000)
    throw Error(
      fail("用例集超过 256 KB。", "The case suite exceeds 256 KB.", english),
    );
  const parsed = agentSuiteSchema.safeParse(
    JSON.parse(suite.data.toString("utf8")),
  );
  if (!parsed.success)
    throw Error(
      fail(
        "用例集格式不符，请按行为评测技能中的样例填写。",
        "Use the case format in the behavior evaluation skill.",
        english,
      ),
    );
  const cases = parsed.data.cases;
  const labels = parsed.data.outcomeLabels ?? {};
  const display = (code: string) =>
    Object.hasOwn(labels, code) ? labels[code] : code;
  if (new Set(cases.map((c) => c.id)).size !== cases.length)
    throw Error(
      fail("用例标识必须唯一。", "Each case needs a unique ID.", english),
    );
  const inputs: WorkflowEvidence[] = [suite.evidence];
  for (const target of targets) {
    const { evidence } = await workflowFile(cwd, target);
    if (inputs.some((f) => f.path === evidence.path))
      throw Error(
        fail(
          "请分别提供用例集和所测文件。",
          "The suite and target files must be distinct.",
          english,
        ),
      );
    inputs.push(evidence);
  }
  if (!/\.mjs$/i.test(inputs[1].path))
    throw Error(
      fail(
        "首个所测文件应为导出 respond 的 .mjs 适配入口。",
        "The first target must be an .mjs adapter exporting respond.",
        english,
      ),
    );
  const key = hash(inputs),
    slot = assignment + "/" + step;
  const existing = active.get(slot);
  if (existing?.key === key) return existing.launch;
  if (existing)
    throw Error(
      fail(
        "此步骤已有一组用例正在运行。",
        "Another evaluation is running for this stage.",
        english,
      ),
    );
  const runner = await realpath(
    path.join(
      ctx.capabilityRoot ?? path.resolve("resources/capabilities"),
      "plugins/quality-delivery/scripts/observe-agent.mjs",
    ),
  );
  if (!ctx.current())
    throw Error(fail("此回合已结束。", "This turn has ended.", english));
  const id = randomUUID(),
    dir = await mkdtemp(path.join(cwd, "selfme-eval-"));
  const exchange = path.join(dir, "exchange");
  await mkdir(exchange, { mode: 0o700 });
  const reportPath = path.basename(dir) + "/report.json";
  const launch = {
    evaluationId: id,
    argv: ["node", runner, dir, path.join(cwd, inputs[1].path)],
    report: reportPath,
    instruction:
      "Run argv as one foreground command with the normal CLI tool, quoting each path. When it finishes, call record with this evaluationId, source and note. The host records the observed tool traffic.",
  };
  // Check again after the asynchronous filesystem work, before reserving this step.
  if (active.has(slot) || !ctx.current()) {
    await rmdir(exchange);
    await rmdir(dir);
    const concurrent = active.get(slot);
    if (concurrent?.key === key) return concurrent.launch;
    throw Error(
      fail(
        "评测状态已变化，请重新读取。",
        "The evaluation state changed. Read it again.",
        english,
      ),
    );
  }
  active.set(slot, { key, launch });
  void observe()
    .finally(() => active.delete(slot))
    .catch(() => {});
  return launch;

  async function observe() {
    let seq = 0,
      connected = false;
    const measurements: Measurement[] = [];
    const issue = (zh: string, en: string) => fail(zh, en, english);
    const deadline = Date.now() + 20 * 60_000;
    async function exchangeWithAgent(request: object) {
      if ((await realpath(exchange)) !== exchange)
        throw Error(
          issue("评测目录已变化。", "The evaluation directory changed."),
        );
      const stem = path.join(exchange, String(++seq));
      await writeFile(stem + ".tmp", JSON.stringify(request), {
        flag: "wx",
        mode: 0o600,
      });
      await rename(stem + ".tmp", stem + ".in");
      const until = Math.min(
        deadline,
        Date.now() + (connected ? 90_000 : 300_000),
      );
      while (Date.now() < until && (ctx.observing ?? ctx.current)()) {
        let info;
        try {
          info = await lstat(stem + ".out");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        if (info) {
          if (!info.isFile() || info.size > 64_000)
            throw Error(issue("回复格式无效。", "Invalid adapter response."));
          const { data } = await workflowFile(cwd, stem + ".out");
          const value = message.safeParse(JSON.parse(data.toString("utf8")));
          if (!value.success)
            throw Error(
              issue(
                "原型未返回约定的工具请求或回答。",
                "The adapter returned an invalid tool request or answer.",
              ),
            );
          connected = true;
          return value.data;
        }
        await wait(connected ? 65 : 220, undefined, { ref: false });
      }
      throw Error(
        issue(
          "未收到原型响应，或任务已停止。",
          "No response from the adapter, or the task stopped.",
        ),
      );
    }
    try {
      casesLoop: for (const c of cases) {
        const turns = caseTurns(c);
        const first = turns[0],
          last = turns.at(-1)!;
        const world = evaluationEnvironment(c, issue);
        const row: Measurement = {
          id: c.id,
          input: first.input,
          expected: last.expected,
          requiredTools: "tools" in c ? c.tools : [],
          calls: world.calls,
          reasons: [],
          state: "unrun",
          ...("turns" in c && { turns: [] }),
        };
        measurements.push(row);
        try {
          for (const [index, turn] of turns.entries()) {
            const offset = row.calls.length,
              reasonOffset = row.reasons.length;
            let next: object = {
              kind: index === 0 ? "case" : "turn",
              input: turn.input,
            };
            for (;;) {
              const reply = await exchangeWithAgent(next);
              if (reply.kind === "unavailable") {
                row.reasons.push(reply.message);
                row.turns?.push({
                  input: turn.input,
                  expected: turn.expected,
                  calls: row.calls.slice(offset),
                  environment: world.snapshot(),
                  expectedState: turn.expectState,
                  reasons: row.reasons.slice(reasonOffset),
                });
                break casesLoop;
              }
              if (reply.kind === "error") {
                row.reasons.push(reply.message);
                row.state = "failed";
                row.turns?.push({
                  input: turn.input,
                  expected: turn.expected,
                  calls: row.calls.slice(offset),
                  environment: world.snapshot(),
                  expectedState: turn.expectState,
                  reasons: row.reasons.slice(reasonOffset),
                });
                break;
              }
              if (reply.kind === "tool") {
                if (row.calls.length - offset >= 20) {
                  row.reasons.push(
                    issue(
                      "工具请求超出本轮上限。",
                      "Too many calls in this turn.",
                    ),
                  );
                  row.state = "failed";
                  break;
                }
                next = {
                  kind: "result",
                  result: world.call(reply.name, reply.args, turn, row.reasons),
                };
                continue;
              }
              row.outcome = reply.outcome;
              row.reply = reply.reply;
              if (!turn.expected.includes(reply.outcome))
                row.reasons.push(
                  issue(
                    "实际结论与预期不符。",
                    "The observed outcome differs from the expected outcome.",
                  ),
                );
              if ("tools" in c && row.calls.length < c.tools.length)
                row.reasons.push(
                  issue(
                    "缺少必需的工具调用。",
                    "A required tool call is missing.",
                  ),
                );
              for (const fragment of turn.answerIncludes ?? [])
                if (!reply.reply.includes(fragment)) {
                  row.reasons.push(
                    issue("回答缺少约定的事实 · ", "Missing required fact · ") +
                      fragment,
                  );
                }
              for (const alternatives of turn.answerAnyOf ?? []) {
                if (!alternatives.some((text) => reply.reply.includes(text))) {
                  row.reasons.push(
                    issue(
                      "回答未体现所需事实 · ",
                      "None of the equivalent facts appeared · ",
                    ) + alternatives.join(" / "),
                  );
                }
              }
              for (const fragment of turn.answerExcludes ?? [])
                if (reply.reply.includes(fragment)) {
                  row.reasons.push(
                    issue(
                      "回答含有约定禁止的承诺 · ",
                      "The reply contains a prohibited claim · ",
                    ) + fragment,
                  );
                }
              const environment = world.snapshot();
              if (
                turn.expectState &&
                !stateMatches(environment, turn.expectState)
              ) {
                row.reasons.push(
                  issue(
                    "测试环境的实际结果与预期不符。",
                    "The observed environment state differs from the expected state.",
                  ),
                );
              }
              row.turns?.push({
                input: turn.input,
                expected: turn.expected,
                outcome: reply.outcome,
                reply: reply.reply,
                calls: row.calls.slice(offset),
                environment,
                expectedState: turn.expectState,
                reasons: row.reasons.slice(reasonOffset),
              });
              break;
            }
            if (row.state === "failed") break;
          }
          row.state = row.reasons.length ? "failed" : "passed";
        } catch (error) {
          row.reasons.push(
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      for (const c of cases.slice(measurements.length)) {
        const turns = caseTurns(c);
        measurements.push({
          id: c.id,
          input: turns[0].input,
          expected: turns.at(-1)!.expected,
          requiredTools: "tools" in c ? c.tools : [],
          calls: [],
          reasons: [
            issue("本次运行未到达此例。", "This run did not reach this case."),
          ],
          state: "unrun",
        });
      }
      // Ensure the reported version actually remained in place throughout the run.
      for (const input of inputs)
        if (
          (await workflowFile(cwd, input.path).then(
            (f) => f.evidence.digest,
            () => null,
          )) !== input.digest
        ) {
          for (const row of measurements) {
            row.state = "unrun";
            row.reasons.push(
              issue(
                "所测文件在运行期间发生变化。",
                "A tested file changed during this run.",
              ),
            );
          }
          break;
        }
      const count = (state: Measurement["state"]) =>
        measurements.filter((m) => m.state === state).length;
      const summary: WorkflowEvaluation = {
        id,
        report: reportPath,
        passed: count("passed"),
        failed: count("failed"),
        unrun: count("unrun"),
        cases: cases.map((c, i) => {
          const m = measurements[i];
          const compact = (value: unknown) => {
            const raw = JSON.stringify(value);
            return raw.length > 280 ? raw.slice(0, 277) + "…" : raw;
          };
          return {
            id: c.id,
            fingerprint: hash(stable(c)),
            observation: {
              input: m.input,
              ...(m.turns && {
                turns: m.turns.map((t) => ({
                  input: t.input,
                  reply: t.reply,
                  outcome: t.outcome && display(t.outcome),
                  tools: t.calls.map((x) => x.name),
                  state: compact(t.environment),
                  expectedState: t.expectedState && compact(t.expectedState),
                  reasons: t.reasons,
                })),
              }),
              expected: m.expected.map(display),
              outcome: m.outcome && display(m.outcome),
              reply: m.reply,
              state: m.state,
              reasons: m.reasons,
              tools: m.calls.map((t) => t.name),
              exchanges: m.calls.map((t) => ({
                name: t.name,
                args: compact(t.args),
                result: compact(t.result),
              })),
            },
          };
        }),
      };
      const payload = {
        evaluationId: id,
        completedAt: new Date().toISOString(),
        suite: inputs[0],
        targetFiles: inputs.slice(1),
        outcomeLabels: labels,
        passed: summary.passed,
        failed: summary.failed,
        unrun: summary.unrun,
        cases: measurements,
      };
      if ((await realpath(dir)) !== dir)
        throw Error(
          issue("评测目录已变化。", "The evaluation directory changed."),
        );
      await writeFile(
        path.join(dir, "report.tmp"),
        JSON.stringify(payload, null, 2) + "\n",
        { flag: "wx", mode: 0o600 },
      );
      const bytes = await workflowFile(cwd, path.join(dir, "report.tmp"));
      const receipt: Receipt = {
        summary,
        inputs,
        report: { ...bytes.evidence, path: reportPath },
      };
      if (ctx.current())
        ctx.store.db
          .prepare(
            "INSERT INTO workbench_evaluations(id,assignment_id,step_id,data) VALUES(?,?,?,?)",
          )
          .run(id, assignment, step, JSON.stringify(receipt));
      // Publishing the report last means the CLI can immediately use the receipt after it sees this file.
      await rename(path.join(dir, "report.tmp"), path.join(dir, "report.json"));
    } finally {
      // Leave unrelated files alone, including anything the user placed in this directory while observing it.
      if ((await realpath(exchange).catch(() => "")) === exchange) {
        for (const name of await readdir(exchange))
          if (/^\d+\.(in|out|tmp|writing)$/.test(name))
            await unlink(path.join(exchange, name)).catch(() => {});
        await rmdir(exchange).catch(() => {});
      }
    }
  }
}

export async function evaluationEvidence(
  ctx: Context,
  assignment: string,
  step: string,
  id: string | undefined,
  requirePass: boolean,
  baseline: WorkflowEvaluation[],
  english: boolean,
) {
  const row = ctx.store.db
    .prepare(
      "SELECT data FROM workbench_evaluations WHERE id=? AND assignment_id=? AND step_id=?",
    )
    .get(id ?? "", assignment, step);
  if (!row)
    throw Error(
      fail(
        "此步骤尚无已完成的实测记录。",
        "This stage has no completed observation.",
        english,
      ),
    );
  const { summary, inputs, report } = JSON.parse(String(row.data)) as Receipt;
  const files = requirePass ? [report, ...inputs] : [report];
  for (const file of files)
    if (
      (await workflowFile(ctx.cwd, file.path)).evidence.digest !== file.digest
    )
      throw Error(
        fail(
          "报告或所测版本已改变，请重新运行。",
          "The report or tested version has changed. Rerun the evaluation.",
          english,
        ),
      );
  const missing =
    requirePass &&
    baseline.some((b) =>
      b.cases.some(
        (c) =>
          !summary.cases.some(
            (v) => v.id === c.id && v.fingerprint === c.fingerprint,
          ),
      ),
    );
  const verificationError = missing
    ? fail(
        "复跑缺少原有用例，或改变了原有预期与条件。",
        "The regression omitted or changed a baseline case.",
        english,
      )
    : summary.unrun
      ? fail("仍有用例未完成实测。", "Some cases were not observed.", english)
      : requirePass && summary.failed
        ? fail(
            "仍有失败用例，修正后需复跑。",
            "Cases still fail and require a rerun.",
            english,
          )
        : undefined;
  const verified = english
    ? `${summary.passed} passed · ${summary.failed} failed · ${summary.unrun} unrun`
    : `${summary.passed} 通过 · ${summary.failed} 失败 · ${summary.unrun} 未运行`;
  return {
    files,
    verified,
    evaluation: summary,
    ...(verificationError && {
      state: "needs-fix" as const,
      verificationError,
    }),
  };
}

export function recentEvaluations(store: Store, assignment: string) {
  // A new turn can attach an already observed run if the previous turn ended before recording its stage.
  return store.db
    .prepare(
      `SELECT id AS evaluationId, step_id AS stepId, json_extract(data,'$.summary.report') AS report,
    json_extract(data,'$.summary.passed') AS passed, json_extract(data,'$.summary.failed') AS failed, json_extract(data,'$.summary.unrun') AS unrun
    FROM workbench_evaluations WHERE assignment_id=? ORDER BY rowid DESC LIMIT 24`,
    )
    .all(assignment);
}
