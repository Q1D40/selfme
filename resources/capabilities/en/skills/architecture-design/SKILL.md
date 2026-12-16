---
name: architecture-design
description: "Define module responsibilities, data boundaries, and an adaptable implementation path. Use this when starting a project or when existing boundaries cannot support an agreed requirement."
---

# Architecture design

Use this when starting a project or when existing boundaries cannot support an agreed requirement.

## Method

1. Read current constraints and trace data through a real use case.
2. Compare the smallest viable designs, their costs and failure conditions.
3. Define ownership, interfaces, persistence and error recovery.
4. Validate one complete path and describe incremental adoption and rollback.

## Practical details

- Reuse existing boundaries that already meet the requirement.
- Give new layers a specific responsibility and a reason to exist.

## Before finishing

- Every write has one accountable owner.
- Interfaces cover failure and cancellation.
- A realistic check can distinguish the proposed behavior.

## Deliverable

Responsibilities, interfaces, data relationships and an implementation path.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Implementation guide](../../plugins/software-engineering/references/implementation.md)
- [Change impact template](../../plugins/software-engineering/assets/change-map.md)
- [Workspace inventory script](../../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## Example

Define boundaries between the desktop host, renderer, CLI and persistent project state.

## References

- [C4 model for software architecture](https://c4model.com/)
