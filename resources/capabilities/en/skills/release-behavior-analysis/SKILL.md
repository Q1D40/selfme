---
name: release-behavior-analysis
description: "Explain an existing release, hand it over or rebuild it, then verify outcomes against the original. Use this to explain a released product, compare builds or independently implement agreed behavior from authorized material."
---

# Release behavior analysis and comparison

Use this to explain a released product, compare builds or independently implement agreed behavior from authorized material.

## Establish the evidence

Confirm the permitted scope, target build and question. Keep originals intact. Use `selfme_release_analysis` on authorized project files. Use `inspect` for an inventory and choose a new project JSON report path when needed. If a local component is missing, SelfMe offers installation in this conversation and resumes the operation. Respect a refusal and identify missing evidence. Preserve existing CLI settings and permissions.

## Explain behavior

Connect a concrete input and observed output to relevant evidence. For authorized code, distinguish candidate names from supported conclusions. Use the returned function evidence and `nextOffset` if the result spans pages. Explain what remains unknown when evidence is unavailable. Lead with the answer and link to the report or function source.

For a function check, set `releaseEvidence: "function"` on `start`. Record the report and original in `files`, the report's function identifier in `procedure` and the supporting line in `quote`. For inventory use the package observation. Confirm the build SHA-256, tool and location. The `release-evidence` step takes the original REA JSON followed by its release file, repeated in pairs if necessary. Extract the actual Evidence from any MCP text envelope. Quote verifiable observations. Identify manual observations separately.

## Scope and verification

Agree whether the result is an explanation, a comparison or independently implemented behavior. Choose technology by required compatibility and maintenance constraints. Keep original assets, third-party terms and permitted use in scope. Focus on observable outputs, existing formats, failure behavior and intentional differences.

For `behavior-match` supply one JSON file in the project with separately captured results, inputs and actual entry points.

```json
{
  "original": "original.zip",
  "rebuilt": "rebuilt/index.html",
  "cases": [
    {"name":"Export old data","input":"sample.json","before":"old/export.txt","after":"new/export.txt"},
    {"name":"Updated title","input":"title.json","before":"old/title.txt","after":"new/title.txt","change":{"reason":"Requested title format","expected":"expected/title.txt"}}
  ],
  "unverified": ["Other platforms have not been checked"]
}
```

SelfMe rereads files, checks outputs and retains fingerprints. Only execution records demonstrate exercised paths. If the original cannot run, document static findings and one-sided tests. Leave equivalence unverified. Include an entry point and a way to repeat a decisive check.

## Example

Use an old note to check opening, saving and exporting in a replacement application.

## References

- [REA installation instructions](https://github.com/morluto/rea/blob/main/docs/getting-started/installation.md)
- [Supported REA targets](https://github.com/morluto/rea/blob/main/docs/reference/supported-targets.md)
