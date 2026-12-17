---
name: interface-review
description: "Review layout, interaction feedback, keyboard use, and window sizes. Use this after UI changes or when someone struggles with an interaction."
---

# Interface review

Use this after UI changes or when someone struggles with an interaction.

## Method

1. Identify the user goal, page and state that expose the problem.
2. Walk the primary action before evaluating visual details.
3. Check navigation, feedback, empty and error states, layout, focus and keyboard use.
4. Capture reproducible evidence and verify any corrections in context.

## Practical details

- Use current data, realistic names, narrow and wide layouts and relevant themes.
- Identify what blocks understanding or progress. Label taste separately.

## Before finishing

- Check access to the main action.
- Verify cancellation, retry and focus return.
- Link each finding to a specific screen and state.

## Deliverable

Interface findings with user impact and retest outcomes.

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

Try connector cards, details, authorization failure and adding a connection.

## References

- [W3C ARIA Authoring Practices](https://www.w3.org/WAI/ARIA/apg/)
- [WCAG 2.2 quick reference](https://www.w3.org/WAI/WCAG22/quickref/)
- [Playwright visual comparisons](https://playwright.dev/docs/test-snapshots)
