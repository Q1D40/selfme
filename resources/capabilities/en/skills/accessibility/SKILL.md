---
name: accessibility
description: "Review keyboard support, focus, semantics, and readability. Use this before release and after changes to interaction."
---

# Accessibility review

Use this before release and after changes to interaction.

## Method

1. Identify the main task, input methods and supported accessibility environments.
2. Use only a keyboard to test reachability, order, focus visibility and return.
3. Check control names, roles, states, labels, form errors and announcements.
4. Review contrast, zoom, motion and the available screen reader experience.

## Practical details

- Prefer native semantics and established keyboard patterns.
- Capture an exact sequence and user impact for every obstruction.

## Before finishing

- Primary tasks can be completed without a mouse.
- Focus returns predictably and errors identify the field and recovery.
- State which assistive technologies and environments were tested.

## Deliverable

Reproducible issues and actual coverage.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Interface delivery guide](../../plugins/design-studio/references/interface-delivery.md)
- [Interaction state examples](../../plugins/design-studio/assets/state-matrix.csv)
- [Static HTML check script](../../../plugins/design-studio/scripts/audit_html.py)

## Example

Check where focus returns after closing a search dialog.

## References

- [W3C ARIA Authoring Practices](https://www.w3.org/WAI/ARIA/apg/)
- [WCAG 2.2 quick reference](https://www.w3.org/WAI/WCAG22/quickref/)
- [W3C form labels](https://www.w3.org/WAI/tutorials/forms/labels/)
