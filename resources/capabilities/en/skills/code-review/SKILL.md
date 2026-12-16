---
name: code-review
description: "Review changes for correctness, regressions, and maintainability. Use this for independent review or before merging."
---

# Code review

Use this for independent review or before merging.

## Method

1. Read the objective, changes, callers and test coverage.
2. Look for observable regressions, invalid states, data loss and boundary mistakes.
3. Trace a concrete trigger and check evidence against the previous behavior.
4. Prioritize by impact and provide a location, reproduction and possible correction.

## Practical details

- Include existing records, error handling and retries.
- Respect a review-only request. Keep stylistic opinions separate.

## Before finishing

- Tie each finding to the change or label it pre-existing.
- State the likely impact and confidence.
- Include verification gaps when findings are absent.

## Deliverable

Review findings with locations and triggers.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Experience and delivery verification guide](../../plugins/quality-delivery/references/verification.md)
- [Verification path examples](../../plugins/quality-delivery/assets/checks.csv)
- [Delivery file checksum script](../../../plugins/quality-delivery/scripts/file_manifest.mjs)

## Example

Check whether a refreshed list loses focus or interrupts IME composition.

## References

- [Google code review practices](https://google.github.io/eng-practices/review/)
