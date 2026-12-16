---
name: bid-response-review
description: "Draft from the tender and addenda; reconcile the lot, prices, final volumes, evidence and missing signatures. Use this to prepare or review a tender response against the applicable procurement documents."
---

# Bid drafting and response verification

Use this to prepare or review a tender response against the applicable procurement documents.

## Scope and sources

Match the project, lot, notice and revision. Pair every clarification with the clause it replaces or supplements. Keep unaffected terms. Cite both sides of unresolved conflicts for confirmation. Separate requirements that can be verified independently. Distinguish fixed dates from deadlines, mandatory requirements from scoring criteria, and evidence due with the bid from evidence due during performance. Apply only stated consequences. For a narrow question trace just the affected files, amounts and attachments.

## Response and evidence

1. Cite the current requirement and the actual response, price row or attachment. Include reproducible locations such as clause, printed page, sheet and row.
2. Trace quantity changes across schedules, line items, subtotals and the letter. Check units, tax basis, precision and pricing method. Recalculate from current data including unchanged fixed charges. Show the original, recomputed amount and difference.
3. Inspect the actual attachment, version, signatory, authority, validity, signature and seal areas. A contents entry establishes inclusion only. If evidence is missing or unreadable, identify exactly what needs inspection.
4. State what the reader should do for each addressed item, discrepancy, missing signature or unknown. Treat computed revisions as proposals until a new document confirms them.

## Prepare a complete bid

For individual questions or review, select only relevant steps. For full preparation use these contracts.

1. Supply one scope JSON in `files` for `requirements`. Use `price`, `mandatory`, `scored` or `format` as appropriate. Cite effective originals for every requirement independently of the quotation. For anonymity include the format requirement and identifiers supported by real source material.

```json
{"lot":"Lot 1","pricing":"items","requirements":[{"id":"P02","kind":"price","requirement":"Volunteer training","quantity":"3","unit":"sessions","source":{"file":"Clarification.pdf","at":"page 1 C01","quote":"Training increases from 2 to 3 sessions"}}]}
```

   The optional `anonymous` object has the form `{"requirementId":"F01","identifiers":[{"file":"Bidder.docx","at":"Bidder name","quote":"Full bidder name"}]}`.

2. For `pricing` supply the schedule CSV and a bid letter (.docx, .md or .txt). Include scope JSON for standalone pricing. Use the header `requirement_id,item,quantity,unit,unit_price,amount,rate_source,rate_location,rate_quote`. Quote CSV fields containing commas. Map each row to its procurement ID and cite the bidder's confirmed rate at its exact location. Include `Bid total: CNY 1234.00` with the actual amount in the letter. For discounts, rates or multiple currencies use `pricing=review`, retain the original format and identify professional checks still needed.
3. For `assembly` supply final Word volumes and a response index. For standalone review also supply the scope JSON. Give every requirement an `addressed`, `pending` or `deviation` entry. Omit `anonymousVolumes` when inapplicable. Propagate changes through the service plan, records, handover and pricing.

```json
{"responses":[{"id":"T01","status":"addressed","response":{"file":"Technical.docx","at":"Chapter 2","quote":"Exact text from the final volume"},"evidence":[{"file":"Plan.docx","at":"Service schedule","quote":"Exact supporting text"}]},{"id":"F02","status":"pending","note":"Authority and signature outstanding"}],"anonymousVolumes":["Technical.docx"]}
```

## Delivery

Lead with submission risks and their locations. Copy the response matrix to the working folder for a clause-by-clause checklist. Recheck affected rows after revisions and retain unresolved items. Render final volumes or inspect in an available reader. Mark pages needing visual checks if fonts or rendering are unavailable. Preserve valid drafts and evidence. Leave system fonts unchanged. Only authorized people can supply originals, authorize, sign or submit.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Bid response matrix](../../plugins/documents/assets/bid-response-matrix.csv)

## Example

A quantity changed. Check the price schedule, letter total and attachments against the amendment.
