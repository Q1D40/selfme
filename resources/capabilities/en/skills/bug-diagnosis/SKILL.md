---
name: bug-diagnosis
description: "Reproduce issues, identify causes, and verify targeted fixes. Use this for errors, stalls or behavior that differs from the agreement."
---

# Diagnose and fix bugs

Use this for errors, stalls or behavior that differs from the agreement.

## Method

1. Capture version, inputs, expected result, actual result and the shortest reproduction.
2. Compare logs and live state along the path to locate the first divergence.
3. Correct the cause within the authorized scope. Add a regression check where useful.
4. Repeat the original path and test a related successful case.

## Practical details

- Preserve evidence and change one condition at a time.
- Distinguish a failed action from delayed feedback or a pending request.

## Before finishing

- Show evidence for the cause.
- Confirm the original failure is resolved.
- Check nearby behavior and identify anything still untested.

## Deliverable

Cause, correction and regression evidence.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Experience and delivery verification guide](../../plugins/quality-delivery/references/verification.md)
- [Verification path examples](../../plugins/quality-delivery/assets/checks.csv)
- [Delivery file checksum script](../../../plugins/quality-delivery/scripts/file_manifest.mjs)

## Example

Investigate a wait after approval and distinguish ongoing work from a question awaiting an answer.

## References

- [Finding regressions with Git bisect](https://git-scm.com/docs/git-bisect)
