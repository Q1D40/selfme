---
name: test-design
description: "Build meaningful checks for important behavior. Use this to verify new or changed behavior."
---

# Test design and execution

Use this to verify new or changed behavior.

## Method

1. List observable outcomes, boundaries and costly regressions.
2. Choose unit, integration or end-to-end checks according to risk.
3. Prepare isolated data, assert meaningful outputs and run the tests.
4. Read failures and retest the affected paths. Record skipped checks separately.

## Practical details

- Use stable inputs and explicit completion signals.
- Cover cancellation, recovery and at least one discriminating negative case.

## Before finishing

- Check that assertions would catch a real regression.
- Report failure, unavailable environment and untested scope separately.
- Keep a repeatable command and evidence.

## Deliverable

Tests, results and coverage boundaries.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Experience and delivery verification guide](../../plugins/quality-delivery/references/verification.md)
- [Verification path examples](../../plugins/quality-delivery/assets/checks.csv)
- [Delivery file checksum script](../../../plugins/quality-delivery/scripts/file_manifest.mjs)

## Example

Verify archiving, restoration, Chinese search and continuity across chats.

## References

- [Node.js test runner](https://nodejs.org/api/test.html)
- [Python unittest](https://docs.python.org/3/library/unittest.html)
- [Playwright best practices](https://playwright.dev/docs/best-practices)
