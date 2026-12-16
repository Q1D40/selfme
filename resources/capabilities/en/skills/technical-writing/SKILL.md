---
name: technical-writing
description: "Document architecture, APIs, operation, and usage. Use this to document architecture, interfaces, operation or user workflows."
---

# Technical writing

Use this to document architecture, interfaces, operation or user workflows.

## Method

1. Identify the reader, version, source of truth and result to achieve.
2. Trace the actual implementation and distinguish checked behavior from plans.
3. Describe prerequisites, commands, steps, outputs, known limits and recovery.
4. Replay the guide from the reader's starting point and maintain links and version notes.

## Practical details

- For a user guide, use the actual control names, success feedback and cropped, captioned screenshots without sensitive data. Follow the supplied public URL and record date and location. Submit data only in an authorized test environment.
- Check correction, withdrawal and retry. Label claims based only on recordings or documents and list untested branches. Reuse step IDs and conditions across versions. Preserve prior material and identify affected steps and images.

## Before finishing

- Verify commands and paths against the current version.
- Check examples and actual results.
- Identify blocked or unobserved behavior.

## Deliverable

Maintainable architecture, API or operating documentation.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Document and presentation production guide](../../plugins/documents/references/production.md)
- [Report structure template](../../plugins/documents/assets/report-outline.md)
- [Presentation storyboard template](../../plugins/documents/assets/storyboard.md)
- [Document page rendering script](../../../plugins/documents/scripts/render_document.py)

## Example

Explain how SelfMe assembles context and resumes interrupted work.

## References

- [Google technical writing courses](https://developers.google.com/tech-writing)
- [Google developer documentation style guide](https://developers.google.com/style)
- [Diátaxis documentation framework](https://diataxis.fr/)
