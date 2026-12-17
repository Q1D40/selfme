---
name: product-experience
description: "Review real usage paths, separating reproduced issues from suggestions. Use this to try an existing product or verify a reported change."
---

# Product review

Use this to try an existing product or verify a reported change.

## Method

1. Read the goal, earlier decisions, known issues and current version.
2. Choose a consequential user journey and prepare isolated materials.
3. Use the ordinary entry point. Record inputs, observations, outcomes and sources.
4. Reproduce significant obstacles, compare expected behavior and independently retest after changes.

## Practical details

- Use the real application and resulting files. Keep user data intact.
- Prioritize practical impact and identify missing access or unavailable environments.

## Before finishing

- Confirm the target version and actual entry point.
- Separate firsthand observations, assumptions and suggestions.
- Verify persistence, recovery and affected adjacent paths.

## Deliverable

Findings, supporting evidence and independent retest results.

## Browser actions

Use the current CLI's exposed, suitable native browser tools first. Follow the instructions returned for this run and keep their connection, visible behavior and pointer. If the entry point is unknown, inspect capabilities once. A ready service does not prove that a page is connected. A failure applies to the affected tool or host only. Check other suitable native entries already exposed. Use Computer Use only if callable, appropriate and authorized. Never request extra desktop access just to change the pointer. Avoid guessing, probing every browser or repeating failed checks.

Use SelfMe when the user specifies `selfme_browser` or no suitable native option is available. Reuse this session's findings within their actual scope. Keep a page with its owning tool. Never mix native identifiers with SelfMe `pageId`. Before switching, reconcile what already happened. Do not repeat submissions with unknown results or bypass a refusal by changing tools. Explain any unavoidable change to a requested page, browser or group and get the user's choice.

With SelfMe, run autonomous checks in the background. For a request to open a page and click, hover, demonstrate or repeat actions, use `open` with `display=window`. To show a link without automation, use `open_external`. Use `hover`, `move`, `drag` and `wait` directly. For ambiguous controls use the latest snapshot's `ref`. Check `error.code` and whether the action took effect before retrying. The isolated profile has no access to everyday logins. Never attach to or enumerate existing tabs. Use `handoff` to stop input and observation before the user takes over. If SelfMe has already paused, do not repeat the handoff or ask again. Once the user chooses Resume or explicitly asks to continue, call `resume` and inspect the page again. Validate the actual page before reporting success.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Experience and delivery verification guide](../../plugins/quality-delivery/references/verification.md)
- [Verification path examples](../../plugins/quality-delivery/assets/checks.csv)
- [Delivery file checksum script](../../../plugins/quality-delivery/scripts/file_manifest.mjs)

## Example

Start empty, add courses, students and assignments, then back up and restore.

## References

- [Nielsen Norman Group guide to usability testing](https://www.nngroup.com/articles/usability-testing-101/)
- [Playwright assertions](https://playwright.dev/docs/test-assertions)
