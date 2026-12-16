---
name: data-query
description: "Aggregate under explicit grain, time and denominator definitions, checking joins and measures. Use this for joins, grouped results or business metrics."
---

# Data queries and statistics

Use this for joins, grouped results or business metrics.

## Method

1. Define population, grain, time window, units and denominator.
2. Inspect schema, keys, join cardinality and the actual read-only boundary.
3. Build a reproducible query with explicit filters, null handling and aggregation.
4. Cross-check sample records and totals independently.

## Practical details

- Use a read-only connection for lookups. Keep writes outside the query unless authorized.
- Prevent double counting at the join. Investigate mismatches before deduplication.

## Before finishing

- Check date boundaries and empty results.
- Confirm row counts before and after joins.
- Validate units, nulls and aggregate arithmetic.

## Deliverable

Repeatable query, metric definitions and checked results.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Data processing and metrics guide](../../plugins/data-analysis/references/analysis.md)
- [Order reconciliation example data](../../plugins/data-analysis/assets/orders.csv)
- [Table reading and profiling script](../../../plugins/data-analysis/scripts/table_profile.mjs)

## Example

Count paid orders by channel and report refunds and pending orders separately.

## References

- [SQLite SELECT](https://www.sqlite.org/lang_select.html)
- [PostgreSQL SELECT](https://www.postgresql.org/docs/current/sql-select.html)
- [Reading CSV in DuckDB](https://duckdb.org/docs/2.0/data/csv/overview)
