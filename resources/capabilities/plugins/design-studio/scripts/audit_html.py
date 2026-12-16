#!/usr/bin/env python3
"""Static HTML checks only. This is not a browser or an accessibility certification."""
import argparse
from collections import Counter
from html.parser import HTMLParser
import json
from pathlib import Path
import sys


class Audit(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.ids = []
        self.labels = []
        self.references = []
        self.inputs = []
        self.images = []
        self.html = []
        self.label_depth = 0

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        line = self.getpos()[0]
        if "id" in values:
            self.ids.append(values["id"])
        if tag == "html":
            self.html.append(values)
        if tag == "label":
            self.label_depth += 1
            if values.get("for"):
                self.labels.append((values["for"], line))
        for key in ("aria-labelledby", "aria-describedby", "aria-controls"):
            for target in (values.get(key) or "").split():
                self.references.append((key, target, line))
        if tag in ("input", "select", "textarea"):
            if tag != "input" or values.get("type", "text").lower() not in ("hidden", "submit", "reset", "button", "image"):
                self.inputs.append((values, line, self.label_depth > 0))
        if tag == "img":
            self.images.append((values, line))

    def handle_endtag(self, tag):
        if tag == "label":
            self.label_depth = max(0, self.label_depth - 1)

    def result(self):
        findings = []
        ids = set(self.ids)
        for identity, count in Counter(self.ids).items():
            if not identity or count > 1:
                findings.append({"code": "duplicate-or-empty-id", "id": identity, "count": count})
        if len(self.html) != 1 or not (self.html[0].get("lang") or "").strip():
            findings.append({"code": "document-language", "detail": "Expected one html element with a language."})
        for relation, target, line in self.references:
            if target not in ids:
                findings.append({"code": "missing-aria-target", "attribute": relation, "target": target, "line": line})
        for target, line in self.labels:
            if target not in ids:
                findings.append({"code": "missing-label-target", "target": target, "line": line})
        labels = {target for target, _ in self.labels}
        for values, line, wrapped in self.inputs:
            if not (wrapped or values.get("id") in labels or (values.get("aria-label") or "").strip() or (values.get("aria-labelledby") or "").strip()):
                findings.append({"code": "control-label-needs-review", "id": values.get("id"), "line": line})
        for values, line in self.images:
            if "alt" not in values:
                findings.append({"code": "image-alt-missing", "line": line})
        return {"findings": findings, "scope": "static-html-only", "requiresRuntimeReview": ["computed accessible names and focus order", "contrast and actual visible layout", "keyboard and dynamic interaction", "framework-generated DOM and responsive behavior"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    args = parser.parse_args()
    if not args.file.is_file() or args.file.stat().st_size > 4 * 1024 * 1024:
        raise ValueError("Input must be an HTML file of at most 4 MiB.")
    audit = Audit()
    audit.feed(args.file.read_text(encoding="utf-8-sig"))
    audit.close()
    result = {"source": str(args.file.resolve()), **audit.result()}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if result["findings"] else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError, UnicodeError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(2)
