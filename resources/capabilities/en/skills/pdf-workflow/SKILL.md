---
name: pdf-workflow
description: "Read, generate, and verify fixed-layout PDFs. Use this to read, prepare or verify a PDF."
---

# PDF reading and creation

Use this to read, prepare or verify a PDF.

## Method

1. Determine whether each relevant page contains text, scans, tables or images.
2. Extract text with source pages. Use OCR as needed and verify uncertain regions against the page.
3. Create or revise the output with the correct page size, fonts and structure.
4. Render actual pages and check breaks, clipping, glyphs and charts.

## Practical details

- Distinguish text extraction from visual checks. Preserve originals and meaningful reading order.
- Inspect signatures, seals and layout on rendered pages. Mark unreadable content.

## Before finishing

- Check numbers and names against the source.
- Inspect pages for missing or clipped text.
- Preserve an editable source where applicable and report limits.

## Deliverable

PDF, extracted material and page checks as requested.

## Supporting files

Read only what the task needs. Reuse tools established in this project or CLI. Use a template when a separate deliverable is useful. Run helpers only in the applicable environment and within the authorized scope.

- [Document and presentation production guide](../../plugins/documents/references/production.md)
- [Report structure template](../../plugins/documents/assets/report-outline.md)
- [Presentation storyboard template](../../plugins/documents/assets/storyboard.md)
- [Document page rendering script](../../../plugins/documents/scripts/render_document.py)

## Example

Read a reference PDF and prepare a shareable explanation with Chinese charts.

## References

- [Anthropic PDF example](https://github.com/anthropics/skills/tree/main/skills/pdf)
- [pypdf documentation](https://pypdf.readthedocs.io/en/stable/)
- [OCRmyPDF for scanned documents](https://ocrmypdf.readthedocs.io/en/latest/)
