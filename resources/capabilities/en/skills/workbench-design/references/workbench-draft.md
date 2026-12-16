# Workbench draft fields

Save portable drafts as UTF-8 JSON. SelfMe assigns IDs, copy provenance and catalog revisions when saving.

| Field | Contents |
| --- | --- |
| `title` and `description` | Required name up to 80 characters and purpose up to 2,000. |
| `category` | `development`, `design`, `content`, `analysis`, `personal` or `null`. |
| `materials`, `deliverables`, `exampleTask` | Each up to 6,000 characters. Use empty strings where inapplicable. |
| `workflowMode` | `adaptive` selects relevant steps. `whole` requires the full process. Omit for no steps. |
| `workflow` | Up to 24 steps with `id`, `title`, `inputs`, `output`, `acceptance`, `requires` and `check`. |
| `composition` | `instructions` and arrays `skills` and `experts` containing objects such as `{"id":"verified-entry-id"}`. Use empty arrays where appropriate. |

Read the current draft or saved entry before adding members. Use actual identifiers returned by the workbench format. Append with `workbench.addSkills` or `workbench.addExperts` and omit unchanged fields. Only for explicit removal or replacement, set `workbench.replaceMembers` to true and supply the complete affected group.

When requested or necessary, use skill or expert draft IDs from this chat. Naming an expert in prose creates no reference. Check `compositionStatus` and `saveTogether`. Read selected skills through `selfme_capability_read` and review `expertInstructions`. Follow `readWith` via `selfme_creation` for individual entries. Ensure responsibilities match the output. Preserve the original and distinguish pending from completed updates.

## Sample task and materials

A trial receives only `exampleTask` and its attached materials. Make it runnable without the original chat. Include short fictional source text after a blank line or provide a real public URL and identify what to inspect. Report verification only after access.

Use `workbench.sampleFiles` with a single filename in `path` and `text` for TXT, CSV, TSV, JSON or Markdown. Alternatively use a relative `fromFile` for an example created in the working directory for this task. This also accepts PDF, DOCX, XLSX, PPTX, PNG, JPEG and WebP. The submission limit is 8 MB. Omit `sampleFiles` and `sampleMaterials` to retain files during revision. When replacing, keep only needed prior entries in `sampleMaterials` and supply new files via `sampleFiles`. Users choose other local files in the editor. Check returned `sampleMaterials`.

Supply the inputs from which the user will generate the output. For example, these three records let a reader identify the outstanding ticket.

```json
{
  "exampleTask": "Reconcile each ticket and list owners of open items.",
  "sampleFiles": [
    {"path":"tickets.csv","text":"id,day,status,owner\nA17,Mon,Assigned,Lin\nB08,Mon,Waiting for parts,Chen\nA17,Tue,Closed,Lin"}
  ]
}
```

Use unique alphanumeric step IDs up to 80 characters, optionally with hyphens or underscores after the first character. List only earlier dependencies in `requires`. Use `{"zh-CN":"…","en":"…"}` for step text and instructions. For user-created material the same final text can occupy both fields. Supply every step field. Limits are 100 characters for a title, 1,200 each for inputs and output, 1,600 for acceptance and 6,000 for instructions.

## Choosing verification

- `review` records a judgment and precise source after checking the business rule.
- `file` reads back a nonempty file and records its fingerprint. Check content, coverage and amounts independently.
- Keep a specialized validator when copying only if its original contract and evidence still apply.

For a maintenance handover, check duplicate IDs and missing fields, reconcile statuses, then read back the outstanding CSV. Each open ID should appear once with source row numbers. Flag unknown owners for confirmation.
