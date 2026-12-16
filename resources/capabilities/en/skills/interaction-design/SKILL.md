---
name: interaction-design
description: "Design task flows, information hierarchy, and useful feedback. Use this when designing a new interface or improving an interaction."
---

# Interaction design

Use this when designing a new interface or improving an interaction.

## Method

1. Map the primary task and the few decisions it needs.
2. Reuse familiar controls and establish hierarchy, initial state and consequences.
3. Cover loading, empty data, failure, cancellation, recovery and insufficient permissions.
4. Walk the flow with keyboard and pointer. Check focus, scrolling and state changes.

## Practical details

- Define exit, retry and reopening behavior before choosing components.
- Keep essential decisions visible. Reveal infrequent details when needed.

## Before finishing

- The main action is directly accessible.
- Feedback reflects the risk of moving or destroying data.
- Routine actions avoid redundant confirmation.

## Deliverable

An interaction flow, state definitions and a usable interface.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Interface delivery guide](../../plugins/design-studio/references/interface-delivery.md)
- [Interaction state examples](../../plugins/design-studio/assets/state-matrix.csv)
- [Static HTML check script](../../../plugins/design-studio/scripts/audit_html.py)

## Example

Connect project selection, renaming and archiving into a coherent flow.

## References

- [Nielsen Norman Group usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/)
- [W3C ARIA Authoring Practices](https://www.w3.org/WAI/ARIA/apg/)
