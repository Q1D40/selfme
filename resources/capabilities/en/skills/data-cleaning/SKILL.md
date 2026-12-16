---
name: data-cleaning
description: "Clean missing values, duplicates and formats using explicit rules and before/after reconciliation. Use this to clean or standardize raw data."
---

# Data cleaning

Use this to clean or standardize raw data.

## Method

1. Inspect encoding, delimiters, identifiers, dates, missing values and anomalies.
2. Define normalization, key, duplicate and conflict rules using business evidence.
3. Apply them to a separate output and preserve rejected records with reasons.
4. Compare keys, counts, totals and representative rows against the source.

## Practical details

- Keep leading zeros, quoted separators and line breaks intact.
- Avoid guessing missing values or silently changing formula-like text.

## Before finishing

- Originals remain recoverable.
- Reconcile removed, retained and unresolved rows.
- Check a read-back sample after saving.

## Deliverable

Clean data, explicit rules and reconciliation notes.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Data processing and metrics guide](../../plugins/data-analysis/references/analysis.md)
- [Order reconciliation example data](../../plugins/data-analysis/assets/orders.csv)
- [Table reading and profiling script](../../../plugins/data-analysis/scripts/table_profile.mjs)

## Example

Clean an order export while preserving customer IDs and reporting conflicting orders.

## References

- [RFC 4180 CSV format](https://www.rfc-editor.org/rfc/rfc4180.html)
- [pandas CSV import options](https://pandas.pydata.org/docs/reference/api/pandas.read_csv.html)
