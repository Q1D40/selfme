# From raw records to a checked result

## Identify the source and metric

Record provenance, grain, keys, period, time zone, missing values, currency, units and denominator. Work on a copy. Check delimiter, encoding, quotes, embedded newlines, leading zeros and date formats. See [RFC 4180](https://www.rfc-editor.org/rfc/rfc4180). Use Node.js 20 or later for the read-only helper.

```sh
node /path/to/table_profile.mjs /data/orders.csv
node /path/to/table_profile.mjs /data/orders.tsv --delimiter tab --encoding utf-8
```

Numeric-looking strings may be identifiers. Unique counts retain up to 10,000 values and mark larger sets with `distinctTruncated=true`. Interpret formula prefixes in context, including valid negative values. The helper never executes cell contents or queries.

## Cleaning

Document key, duplicate, conflict and exclusion rules. Keep original values and rejected rows traceable. Reuse `parseDelimited`, `encodeDelimited` and `profileTable` when appropriate. Treat formula-like text carefully when exporting for spreadsheets. Record intentional changes. Use streaming or database support for larger files.

## Queries and statistics

Confirm join cardinality. Diagnose row multiplication before aggregation. Specify numerators, denominators, units and filters. Recompute ratios from components and use minor units or decimal arithmetic for money. Use an actual read-only connection for inspection. A SELECT prefix alone cannot guarantee read-only behavior. Keep imports and writes within scope.

## Spreadsheets and charts

Preserve source data, formulas and references. Mark missing values separately from zero. Check saved results, units, axes, ordering and rounding. Reconcile counts, keys and totals against an independent source calculation.

## Independent check

The six rows in `assets/orders.csv` include an exact duplicate of order 0002. With the specified key there are five orders. For original paid sales, include only `status=paid`. Two orders total 200.50 and average 100.25. Report the 99.50 refund separately. Exclude cancelled and pending orders. Preserve the blank amount, quoted comma, leading zeros and multiline note.
