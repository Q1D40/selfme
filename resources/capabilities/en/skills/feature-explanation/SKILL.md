---
name: feature-explanation
description: "Map existing features so people can understand their behavior and limits. Use this to understand a product, explain a feature or check the impact of a change."
---

# Map and explain features

Use this to understand a product, explain a feature or check the impact of a change.

## Method

1. Identify what people can do in the current version from the interface, implementation and delivery records.
2. Group by purpose with dependencies, inputs, outputs and missing connections.
3. Link each claim to implementation or tests. Avoid inferring behavior from filenames.
4. Explain behavior and limits with an example. Flag checks still needed.

## Practical details

- Start with what a concrete action changes. Offer implementation detail when useful.
- Code, access and successful verification require distinct evidence.

## Before finishing

- Match the version in use.
- Distinguish implemented, verified and unavailable behavior.
- Use terms that help the user decide.

## Deliverable

A feature guide grounded in the current product.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Research and decision guide](../../plugins/product-methods/references/investigation.md)
- [Decision record template](../../plugins/product-methods/assets/decision-note.md)

## Example

Explain what project decisions are shared across chats and what stays separate.

## References

- [Diátaxis documentation framework](https://diataxis.fr/)
