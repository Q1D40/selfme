---
name: local-delivery
description: "Make deliverables run locally, open easily, and support further work. Use this to hand over a local result or prepare it for a trial."
---

# Local execution and delivery

Use this to hand over a local result or prepare it for a trial.

## Method

1. Locate the normal entry point, required dependencies and expected runtime.
2. Check whether a suitable service is already running and who owns it.
3. Start only the necessary local process and verify the actual page or artifact.
4. Provide a direct entry point and the minimum instructions to restart and stop it.

## Practical details

- Keep local delivery local unless explicitly authorized to publish.
- Protect user processes, avoid port conflicts and clean up only owned temporary processes.

## Before finishing

- Confirm the result opens from the supplied path.
- Check assets and data behavior beyond server readiness.
- Give a recovery path for unavailable dependencies.

## Deliverable

Usable local output, run instructions and verification.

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

Open a course tool directly and retain links to its source and changes.

## References

- [Python subprocess](https://docs.python.org/3/library/subprocess.html)
- [Node.js child processes](https://nodejs.org/api/child_process.html)
