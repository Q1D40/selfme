---
name: refactoring
description: "Improve code structure while preserving confirmed behavior. Use this when repeated logic or mixed responsibilities impede maintenance."
---

# Refactoring

Use this when repeated logic or mixed responsibilities impede maintenance.

## Method

1. Identify behavior that must remain and capture a baseline.
2. Separate responsibilities along a stable boundary and migrate incrementally.
3. Update callers and remove superseded code and assets after checking references.
4. Repeat behavior and compatibility checks at each meaningful step.

## Practical details

- Keep unrelated feature changes separate.
- Preserve public contracts and stored data unless a migration was requested.

## Before finishing

- Verify the original user path.
- Check old callers and compatibility.
- Search for unused dependencies and obsolete resources.

## Deliverable

Structural improvements, compatibility results and cleanup record.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Implementation guide](../../plugins/software-engineering/references/implementation.md)
- [Change impact template](../../plugins/software-engineering/assets/change-map.md)
- [Workspace inventory script](../../../plugins/software-engineering/scripts/workspace_inventory.mjs)

## Example

Share components between a design preview and application while preserving interaction.

## References

- [Martin Fowler's refactoring catalog](https://refactoring.com/catalog/)
- [The Practical Test Pyramid](https://martinfowler.com/articles/practical-test-pyramid.html)
