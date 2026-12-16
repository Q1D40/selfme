---
name: agent-behavior-evaluation
description: "Run the delivered agent through its ordinary entry; check replies, permitted tools and outcomes across turns. Use this to build, adopt or diagnose an agent that uses tools."
---

# Agent behavior evaluation

Use this to build, adopt or diagnose an agent that uses tools.

## Set up a real target

Identify the goal, observable outcome, stop conditions, independent entry point, environment, inference provider and owners of tools and state. Separate the developer's CLI from the delivered application's inference path. Reuse an existing framework where appropriate. Add delegation, memory or configuration only when needed.

Let real inference choose actions from the request and observed results. Enforce permissions, inputs, writes, retries, limits and cancellation in code. Preserve confirmed facts, update changed intent and reconcile uncertain effects. For read-only research check sources, accuracy and limits. Use only the selected provider. Never copy keys or read CLI credential files. If a dependency fails, retain diagnostics and mark affected cases unrun. Never substitute scripted replies for inference.

Run the ordinary command in a fresh session with an unseen request. Inspect actual calls and test data. Keep expected answers away from the model.

## Cases and adapter

Adapt the real program through a thin local ES module exporting asynchronous `respond(input, tools)` returning `{outcome, reply}`. Return a stable business identifier and the unaltered reply. Forward actual tool interactions, including for Python, CLI or service targets. Include source, prompts, tool definitions and relevant non-secret configuration in measured files. Identify external services and versions. Do not infer outcomes in the adapter, repair the reply or inspect the expected results.

Include the happy path, both sides of a boundary, missing information, a tool failure, corrected intent and a held-out case. Use `outcomeLabels` for display, `answerIncludes` and `answerExcludes` for required and forbidden facts, and `answerAnyOf` for equivalent expressions such as `[["three copies","3 copies"],["fourteen days","14 days"]]`. Check one alternative per group. Review tone, completeness and unsupported claims separately.

```json
{"cases":[{"id":"missing","input":"Can you check my booking?","expected":["ask_for_reference"],"tools":[]},{"id":"unknown","input":"Is booking A17 valid?","expected":["not_found"],"tools":[{"name":"lookup","args":{"id":"A17"},"result":{"found":false}}]}]}
```

The target calls `await tools.call("lookup", {id:"A17"})`. Only declared isolated data returns through this interface. Observe arguments, order and results. Avoid production accounts and transactions. Preserve errors and handoff needs.

## Multi-turn cases

For stateful cases supply `id`, `turns` and `environment`. Each turn includes `input` and acceptable `expected` outcomes, optionally `allow` (empty forbids all tools), `expectState`, `answerIncludes` and `answerExcludes`. The observer owns `environment.initial`. Each rule in `environment.tools` has `name`, `args` and `result` with optional `when`, `set` and `limit`. The first rule matching name, arguments and state applies. Record the call and update state. Unmatched or unauthorized calls fail. Test a timeout after a state change. Use fixed sequences only when order is required.

Keep turns of one case in the same process and isolate cases. `respond(input, tools, session)` receives prior `history` entries with `role` and `content`. Alternatively keep the real session in the adapter process. Use the ordinary inference and business implementation.

## Run and retest

1. Save the JSON suite and runnable target in the project. Read the current assignment and records through `selfme_workflow` when available. Record the prerequisites of the applicable step.
2. For run verification call `prepare_run` with `assignmentId`, `revision`, `stepId`, `suite` and `targetFiles`. List the .mjs entry exporting respond first, then each other measured file. Run the returned `argv` in the foreground through the CLI under current permissions. Quote each path separately. SelfMe issues inputs, returns isolated results and records observations.
3. Read `report.json`. Use `record` with `state=done`, `evaluationId`, `note` and `source` to link the actual record. Preserve failures and the original suite before corrections. Replay them before extending coverage. Separate passed, failed and unrun cases. Outside a workbench use the project's test framework with equivalent cases and return raw traces and commands.
4. Deliver the runnable target, source, dependencies, a command for fresh input, reports and remaining gaps. Explain the most consequential case and the before and after results. State which real integrations were exercised.

## Example

Check whether a service agent honors a changed request after a delayed result and whether a retry duplicates the transaction.
