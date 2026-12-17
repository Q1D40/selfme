---
name: frontend-development
description: "Implement pages, components, state, and frontend data flows. Use this for browser interfaces and frontend maintenance."
---

# Frontend development

Use this for browser interfaces and frontend maintenance.

## Method

1. Follow the project's framework, component conventions and visual baseline.
2. Implement the main event and state flow with real data contracts.
3. Handle loading, empty results, errors, retries and stale responses.
4. Exercise the real interface across relevant viewports, inputs and themes.

## Practical details

- Separate local interaction state from persisted or shared data.
- Respect IME composition, focus, selection and scroll position during updates.

## Before finishing

- Inspect the actual rendered layout.
- Check the primary keyboard and pointer paths.
- Verify recovery and neighboring behavior.

## Deliverable

Working frontend and observed checks.

## Browser actions

Use the current CLI's exposed, suitable native browser tools first. Follow the instructions returned for this run and keep their connection, visible behavior and pointer. If the entry point is unknown, inspect capabilities once. A ready service does not prove that a page is connected. A failure applies to the affected tool or host only. Check other suitable native entries already exposed. Use Computer Use only if callable, appropriate and authorized. Never request extra desktop access just to change the pointer. Avoid guessing, probing every browser or repeating failed checks.

Use SelfMe when the user specifies `selfme_browser` or no suitable native option is available. Reuse this session's findings within their actual scope. Keep a page with its owning tool. Never mix native identifiers with SelfMe `pageId`. Before switching, reconcile what already happened. Do not repeat submissions with unknown results or bypass a refusal by changing tools. Explain any unavoidable change to a requested page, browser or group and get the user's choice.

With SelfMe, run autonomous checks in the background. For a request to open a page and click, hover, demonstrate or repeat actions, use `open` with `display=window`. To show a link without automation, use `open_external`. Use `hover`, `move`, `drag` and `wait` directly. For ambiguous controls use the latest snapshot's `ref`. Check `error.code` and whether the action took effect before retrying. The isolated profile has no access to everyday logins. Never attach to or enumerate existing tabs. Use `handoff` to stop input and observation before the user takes over. If SelfMe has already paused, do not repeat the handoff or ask again. Once the user chooses Resume or explicitly asks to continue, call `resume` and inspect the page again. Validate the actual page before reporting success.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Implementation guide](../../plugins/software-engineering/references/implementation.md)
- [Change impact template](../../plugins/software-engineering/assets/change-map.md)
- [Workspace inventory script](../../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## Example

Build a project list with Chinese search, an empty state and error recovery.

## References

- [MDN web forms](https://developer.mozilla.org/en-US/docs/Learn_web_development/Extensions/Forms)
- [Using Fetch on MDN](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch)
