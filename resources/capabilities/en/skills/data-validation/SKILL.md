---
name: data-validation
description: "Independently check transformations, aggregates and exports to locate missing, duplicate or inconsistent data. Use this to check processed data or investigate mismatched totals."
---

# Data reconciliation

Use this to check processed data or investigate mismatched totals.

## Method

1. Reconstruct an independent baseline from the original source.
2. Compare keys, counts, ranges, totals and relevant subgroups.
3. Isolate differences and trace them back to records and transformation rules.
4. Report confirmed discrepancies and uncovered scope separately.

## Practical details

- Use matching units, cutoffs and rounding rules.
- Test duplicates, missing keys and equal totals with different underlying rows.

## Before finishing

- Every difference has a reproducible location.
- Reconcile totals after each adjustment.
- Identify unverified segments and their impact.

## Deliverable

Traceable discrepancy list and reconciliation conclusion.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Data processing and metrics guide](../../plugins/data-analysis/references/analysis.md)
- [Order reconciliation example data](../../plugins/data-analysis/assets/orders.csv)
- [Table reading and profiling script](../../../plugins/data-analysis/scripts/table_profile.mjs)

## Example

Reconcile cleaned orders and confirm each duplicate is deducted only under the agreed rule.
