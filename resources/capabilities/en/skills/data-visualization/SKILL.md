---
name: data-visualization
description: "Turn actual data into interpretable, checkable charts and deliverable files. Use this to explain comparisons, trends, distributions or composition."
---

# Data visualization

Use this to explain comparisons, trends, distributions or composition.

## Method

1. Identify the decision and the comparison the reader needs.
2. Verify underlying figures and choose a chart suited to the question.
3. Set honest scales, units, labels, annotations and accessible colors.
4. Compare the rendered chart to source values and test at the target size.

## Practical details

- Keep missing periods visible. Explain changes in scope or denominator.
- Prefer direct labels and restrained emphasis over decoration.

## Before finishing

- Check axes, baselines, order and proportions.
- Confirm labels and source dates.
- Keep the data and chart editable where possible.

## Deliverable

Chart, editable source and metric definitions.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Data processing and metrics guide](../../plugins/data-analysis/references/analysis.md)
- [Order reconciliation example data](../../plugins/data-analysis/assets/orders.csv)
- [Table reading and profiling script](../../../plugins/data-analysis/scripts/table_profile.mjs)

## Example

Plot monthly course completion with real denominators and visible gaps.

## References

- [Matplotlib gallery](https://matplotlib.org/stable/gallery/index.html)
- [Vega-Lite chart grammar](https://vega.github.io/vega-lite/docs/)
