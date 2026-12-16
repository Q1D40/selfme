---
name: agent-runtime-design
description: "Build a standalone agent that can reason, call tools and reconcile outcomes after failures. Use this to build or extend a runnable agent."
---

# Agent runtime design and implementation

Use this to build or extend a runnable agent.

Pick one real task and connect the ordinary entry point to an observable result. Identify the development CLI, the product's own inference service and its end user separately. Reuse supported SDKs and CLIs. Add adapters only for genuine protocol gaps. Preserve evidence during diagnosis.

## Reasoning and action

- Make a small request from the product process. Verify the response shape, errors and timeout. Use the configured runtime or supported local CLI without reading credentials. Document where to configure it. Minimize logging. If unavailable, run deterministic checks independently and mark gaps. After changing models, repeat a path with a tool result.
- For retrieval, locate the versioned source and reconcile conflicts, superseded rules and missing information. For action, let the model choose the next step from the request and actual results. Validate arguments, permissions and scope in the host. Track the evidence behind each answer. Use an existing loop or define exits for final answers, cancellation, tool failures, exhausted budgets and human handoff.
- Separate drafts, approval, execution and verified effects. Check the latest intent after a correction or withdrawal. A timed-out write may have succeeded. Reconcile it with a receipt or the same idempotency key before retrying. Make business state independently queryable. Text cannot grant credentials, tools or consent.
- Define request, session and account lifetimes, restoration and deletion. Retain decisions, choices and sources for follow-ups. Retrieve long material on demand. Isolate users. Delegate only for independent evidence or useful parallel work, passing constraints, evidence and stopping conditions.

## Implementation and handoff

Reuse the framework's tool protocol. For a small Node.js application the engineering plugin includes `scripts/run-agent-turn.mjs`. Its provider-independent `infer` reads messages and returns one tool request or a final response. Declare validation, access mode and execution per tool. Return a boolean from `validate`, such as `schema.safeParse(args).success`. Connect `authorize` to the application's actual confirmation state. Reuse completed write receipts within a turn. Reconcile uncertain outcomes against durable receipts. Issue distinct operation IDs for separately approved identical inputs. Propagate cancellation, set inference and tool timeouts, persist write keys and pass per-user `history`.

Prefer structured output or supported tool calls. Treat malformed responses, unknown actions or missing fields as protocol errors with bounded retries and a deadline. Preserve the last valid result if a dependency fails.

Start through the user-facing command, service or interface with a new phrasing. Check writes in a separate process or independent lookup. Trace read-only answers to originals and accept equivalent counts and dates. Distinguish isolated tests, real inference and production coverage. Deliver source, configuration guidance, startup, input replacement, stop and retest instructions and evidence. Reuse the same inference and tools for regression testing.

## Example

Support changing, confirming, withdrawing and looking up a return request.
