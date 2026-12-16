# Documents and presentations

## Word and DOCX

Inspect the supplied template, styles, headings, margins and existing fields before editing. Preserve unaffected text, links and images. Use native headings, lists and tables. Check table headers, wrapping, totals, captions, sections, page numbers and the table of contents. Use `assets/report-outline.md` when useful. A DOCX writer such as python-docx needs a separate renderer for page checks.

## PDF

Identify text, scanned pages, forms, signatures and embedded images. Locate important values by page. Cross-check extraction, OCR and visual evidence. Inspect page count, glyphs, charts, font substitution, margins and clipping. Test links and forms separately. Preserve the requested editable source.

## PowerPoint and PPTX

Preserve the master, layouts, aspect ratio and theme. Plan one takeaway with evidence per slide using `assets/storyboard.md` if useful. Retain editable charts and source data where practical, preserve image proportions and record sources. Check text wrapping, contrast, overlap and slide bounds after rendering. Office versions and font substitution can change the result. Confirm template features survive the chosen editor.

## Local rendering

The helper needs Python 3, LibreOffice and Poppler. Use the installed tools without changing the user's open Office windows or installing dependencies automatically.

```sh
python3 /path/to/render_document.py --check
python3 /path/to/render_document.py /output/report.docx --output /new-page-directory
```

Use a fresh directory. DOCX, PPTX and PDF input produce PNGs. Office output also retains a PDF for review. The default limit is 100 pages. Use `--max-pages` from 1 to 500. A report with `complete=false` covers only part of the file. The availability check only locates dependencies. Follow native approvals when launching. If blocked, preserve the deliverable and report unverified pages without expanding permissions or repeating the same failure.

## References

- [python-docx](https://python-docx.readthedocs.io/en/latest/)
- [python-pptx](https://python-pptx.readthedocs.io/en/latest/)
- [LibreOffice command-line options](https://help.libreoffice.org/latest/en-US/text/shared/guide/start_parameters.html)
