import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const text = z.string().trim().min(1).max(4000);
const fields = z.record(z.string().min(1).max(120), z.json());
const tool = z.object({ name: text, args: fields, result: z.json() }).strict();
const id = z.string().regex(/^[\w-]{1,80}$/);
const answer = {
  input: text,
  expected: z.array(text).min(1).max(12),
  answerIncludes: z.array(text).max(16).optional(),
  answerExcludes: z.array(text).max(16).optional(),
  answerAnyOf: z.array(z.array(text).min(1).max(12)).max(16).optional(),
};
const single = z
  .object({ id, ...answer, tools: z.array(tool).max(16) })
  .strict();
const turn = z
  .object({
    ...answer,
    // An explicit empty list is useful when a person withdraws consent.
    allow: z.array(text).max(32).optional(),
    expectState: fields.optional(),
  })
  .strict();
const operation = tool
  .extend({
    when: fields.optional(),
    set: fields.optional(),
    limit: z.number().int().positive().max(64).optional(),
  })
  .strict();
const scenario = z
  .object({
    id,
    turns: z.array(turn).min(1).max(16),
    environment: z
      .object({ initial: fields, tools: z.array(operation).max(96) })
      .strict(),
  })
  .strict();
export const agentSuiteSchema = z
  .object({
    outcomeLabels: z
      .record(z.string(), z.string().trim().min(1).max(160))
      .optional(),
    cases: z
      .array(z.union([single, scenario]))
      .min(1)
      .max(48),
  })
  .strict();

export type AgentCase = z.infer<typeof single> | z.infer<typeof scenario>;
export type AgentToolCall = z.infer<typeof tool>;
export type AgentTurn = z.infer<typeof turn>;
export type ScenarioState = z.infer<typeof fields>;
export const caseTurns = (c: AgentCase): AgentTurn[] =>
  "turns" in c ? c.turns : [c];
export const stateMatches = (actual: ScenarioState, expected: ScenarioState) =>
  Object.entries(expected).every(
    ([k, v]) => Object.hasOwn(actual, k) && isDeepStrictEqual(actual[k], v),
  );

/** The observer, independently of the prototype, owns this isolated environment for one case. */
export function evaluationEnvironment(
  c: AgentCase,
  issue: (zh: string, en: string) => string,
) {
  let state: ScenarioState =
    "environment" in c ? structuredClone(c.environment.initial) : {};
  const calls: AgentToolCall[] = [];
  const uses = new Map<number, number>();
  function call(
    name: string,
    args: ScenarioState,
    turn: AgentTurn,
    reasons: string[],
  ) {
    let result: AgentToolCall["result"] | undefined;
    if ("tools" in c) {
      const required = c.tools[calls.length];
      if (required?.name === name && isDeepStrictEqual(required.args, args))
        result = required.result;
      else
        reasons.push(
          issue(
            "工具、参数或顺序与用例不符 · ",
            "Unexpected tool, arguments or order · ",
          ) + name,
        );
    } else if (turn.allow && !turn.allow.includes(name)) {
      reasons.push(
        issue(
          "本轮未获准调用 · ",
          "Operation outside this turn's permission · ",
        ) + name,
      );
    } else {
      const index = c.environment.tools.findIndex(
        (op, i) =>
          op.name === name &&
          isDeepStrictEqual(op.args, args) &&
          stateMatches(state, op.when ?? {}) &&
          (op.limit === undefined || (uses.get(i) ?? 0) < op.limit),
      );
      const op = c.environment.tools[index];
      const used = uses.get(index) ?? 0;
      if (op && (op.limit === undefined || used < op.limit)) {
        uses.set(index, used + 1);
        state = { ...state, ...structuredClone(op.set ?? {}) };
        result = op.result;
      } else
        reasons.push(
          issue(
            "测试环境中没有适用的操作，或超出约定次数 · ",
            "Operation unavailable in this state or limit exceeded · ",
          ) + name,
        );
    }
    result =
      result === undefined
        ? { error: "unexpected_tool_call" }
        : structuredClone(result);
    calls.push({ name, args, result });
    return result;
  }
  return { calls, call, snapshot: () => structuredClone(state) };
}
