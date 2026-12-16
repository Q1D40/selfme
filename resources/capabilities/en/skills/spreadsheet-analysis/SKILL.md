---
name: spreadsheet-analysis
description: "Work with spreadsheets, formulas, statistics, and understandable results. Use this to analyze or prepare a spreadsheet."
---

# Spreadsheets and data analysis

Use this to analyze or prepare a spreadsheet.

## Method

1. Inspect the source, sheet structure, types, units, scope and missing data.
2. Preserve original values and distinguish inputs, transformations and outputs.
3. Use editable formulas where appropriate and investigate errors or unusual values.
4. Recompute a sample independently and present the answer in a suitable table or chart.

## Practical details

- Preserve IDs, dates, references and number formats.
- Open the saved workbook and check formula results in a compatible environment.

## Before finishing

- Confirm totals, units and denominators.
- Check outliers, missing inputs and formula ranges.
- Inspect readability, labels and editability.

## Deliverable

Editable workbook, calculation basis and explanation.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Data processing and metrics guide](../../plugins/data-analysis/references/analysis.md)
- [Order reconciliation example data](../../plugins/data-analysis/assets/orders.csv)
- [Table reading and profiling script](../../../plugins/data-analysis/scripts/table_profile.mjs)

## Example

Analyze course submissions and reviews with formulas and Chinese column names.

## References

- [Anthropic spreadsheet example](https://github.com/anthropics/skills/tree/main/skills/xlsx)
- [openpyxl documentation](https://openpyxl.readthedocs.io/en/stable/)
