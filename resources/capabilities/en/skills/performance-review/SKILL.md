---
name: performance-review
description: "Diagnose performance from actual timing and resource use. Use this for latency, jank, excess resource use or low throughput."
---

# Performance diagnosis

Use this for latency, jank, excess resource use or low throughput.

## Method

1. Define a repeatable workload and measure a baseline.
2. Separate waiting, computation, I/O and rendering using appropriate instrumentation.
3. Change the verified bottleneck with a focused intervention.
4. Run the same workload and compare performance and correctness.

## Practical details

- Keep environment, data volume and measurement conditions comparable.
- Record variance and the effect of startup or cache state.

## Before finishing

- Identify where the time or memory goes.
- Confirm improvements hold across repeated measurements.
- Verify behavior and resource cleanup.

## Deliverable

Baseline, bottleneck and follow-up measurements.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Experience and delivery verification guide](../../plugins/quality-delivery/references/verification.md)
- [Verification path examples](../../plugins/quality-delivery/assets/checks.csv)
- [Delivery file checksum script](../../../plugins/quality-delivery/scripts/file_manifest.mjs)

## Example

Find why a list reflows and its scroll position drifts during typing.

## References

- [Chrome performance analysis](https://developer.chrome.com/docs/devtools/performance)
- [Node.js performance measurement](https://nodejs.org/api/perf_hooks.html)
