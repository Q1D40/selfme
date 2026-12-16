#!/usr/bin/env python3
"""Verify a PPTX and exercise edits with isolated copies and an Office renderer."""

from decimal import Decimal, InvalidOperation
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import posixpath
import re
import shutil
import signal
import subprocess
import sys
import unicodedata
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from render_document import pdf_filter, render_environment, run, tools

NS = {
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "c": "http://schemas.openxmlformats.org/drawingml/2006/chart",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
}
for alias, uri in NS.items():
    ET.register_namespace(alias, uri)


class InvalidPresentation(ValueError):
    def __init__(self, code, slide=None):
        self.code = code
        self.slide = slide


def ensure(condition, code, slide=None):
    if not condition:
        raise InvalidPresentation(code, slide)


def xml(archive, name):
    data = archive.read(name)
    ensure(not re.search(rb"<!\s*(?:DOCTYPE|ENTITY)", data.replace(b"\0", b""), re.I), "package")
    return ET.fromstring(data)


def validate_package(archive):
    entries = archive.infolist()
    ensure(len(entries) <= 5000 and sum(entry.file_size for entry in entries) <= 256 * 1024 * 1024, "package")
    ensure(len({entry.filename for entry in entries}) == len(entries), "package")
    for entry in entries:
        name = entry.filename
        ensure(not (name.startswith("/") or "\\" in name or ".." in PurePosixPath(name).parts), "package")
        ensure(not entry.flag_bits & 1, "package")
        ensure(not re.search(r"(?:activeX/|vbaProject|oleObject|externalLinks/|connections\.xml)", name, re.I), "active")
        if "/embeddings/" in name and not entry.is_dir():
            ensure(name.lower().endswith(".xlsx") and entry.file_size <= 32 * 1024 * 1024, "active")
            with ZipFile(BytesIO(archive.read(name))) as book:
                validate_package(book)
        if name.endswith(".rels"):
            for rel in xml(archive, name):
                if rel.get("TargetMode", "").lower() == "external":
                    ensure(rel.get("Type", "").endswith("/hyperlink"), "active")


def relationships(archive, owner):
    directory, name = posixpath.split(owner)
    rels = posixpath.join(directory, "_rels", name + ".rels")
    if rels not in archive.namelist():
        return {}
    targets = {}
    for rel in xml(archive, rels):
        if rel.get("TargetMode", "").lower() == "external":
            continue
        target = rel.attrib["Target"]
        target = posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join(directory, target))
        ensure(not target.startswith("../") and "\\" not in target and ":" not in target, "package")
        targets[rel.attrib["Id"]] = (rel.attrib["Type"].rsplit("/", 1)[-1], target)
    return targets


def related(rels, element, kind):
    record = rels.get(element.get("{" + NS["r"] + "}id"))
    ensure(record and record[0] == kind, "package")
    return record[1]


def paragraphs(element):
    return ["".join(node.text or "" for node in p.findall(".//a:t", NS)) for p in element.findall(".//a:p", NS)]


def slide_title(slide, height):
    candidates = []
    for shape in slide.findall(".//p:sp", NS):
        text = " ".join(paragraphs(shape)).strip()
        if not text:
            continue
        placeholder = shape.find("p:nvSpPr/p:nvPr/p:ph", NS)
        name = shape.find("p:nvSpPr/p:cNvPr", NS)
        if (placeholder is not None and placeholder.get("type") in ("title", "ctrTitle")) or (
            name is not None and name.get("name", "").lower() in ("title", "headline")
        ):
            return text
        offset = shape.find("p:spPr/a:xfrm/a:off", NS)
        if offset is None or int(offset.get("y", "0")) <= height * .45:
            size = max((int(run.get("sz", "0")) for run in shape.findall(".//a:rPr", NS)), default=0)
            candidates.append((size, text))
    return max(candidates, key=lambda choice: choice[0], default=(0, ""))[1] or next((p for p in paragraphs(slide) if p.strip()), "")


def read_slides(archive):
    start = "ppt/presentation.xml"
    rels = relationships(archive, start)
    presentation = xml(archive, start)
    ids = presentation.findall("p:sldIdLst/p:sldId", NS)
    size = presentation.find("p:sldSz", NS)
    height = int(size.get("cy", "0")) if size is not None else 0
    ensure(0 < len(ids) <= 120, "slides")
    slides = []
    for number, item in enumerate(ids, 1):
        source = related(rels, item, "slide")
        slide = xml(archive, source)
        title = slide_title(slide, height)
        notes = ""
        slide_rels = relationships(archive, source)
        notes_path = next((target for kind, target in slide_rels.values() if kind == "notesSlide"), None)
        if notes_path:
            for body in xml(archive, notes_path).findall(".//p:sp", NS):
                placeholder = body.find("p:nvSpPr/p:nvPr/p:ph", NS)
                if placeholder is not None and placeholder.get("type") == "body":
                    notes = "\n".join(paragraphs(body)).strip()
                    if notes:
                        break
        slides.append((source, slide, slide_rels, {"number": number, "title": title[:180], "notes": notes[:5000]}))
    return slides


def slide_at(slides, number):
    ensure(1 <= number <= len(slides), "slide-reference", number)
    return slides[number - 1]


def edit_text(slides, edit, changed=False):
    filename, slide, _, _ = slide_at(slides, edit["slide"])
    before, after = (edit["after"], edit["before"]) if changed else (edit["before"], edit["after"])
    matches = []
    for paragraph in slide.findall(".//a:p", NS):
        runs = paragraph.findall("a:r/a:t", NS)
        raw = "".join(run.text or "" for run in runs)
        if before in raw:
            matches.extend((runs, match.start()) for match in re.finditer(re.escape(before), raw))
    ensure(len(matches) == 1, "editable-text", edit["slide"])
    if changed:
        return
    (runs, start), = matches
    end = start + len(before)
    offset = 0
    for text in runs:
        original = text.text or ""
        next_offset = offset + len(original)
        if offset < end and next_offset > start:
            insert = after if offset <= start < next_offset else ""
            text.text = original[:max(0, start - offset)] + insert + original[max(0, end - offset):]
            if text.text[:1].isspace() or text.text[-1:].isspace():
                text.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
        offset = next_offset
    return filename, ET.tostring(slide, encoding="utf-8")


def chart_cells(formula):
    match = re.fullmatch(r"(?:'((?:[^']|'')+)'|([^'!]+))!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?", formula)
    ensure(match, "chart-workbook")
    quoted, plain, start_column, start_row, end_column, end_row = match.groups()
    start_row, end_row = int(start_row), int(end_row or start_row)
    end_column = end_column or start_column
    sheet = (quoted or plain).replace("''", "'")
    if start_column == end_column:
        ensure(0 <= end_row - start_row <= 10000, "chart-workbook")
        return sheet, [start_column + str(row) for row in range(start_row, end_row + 1)]
    ensure(start_row == end_row, "chart-workbook")
    def ordinal(column):
        order = 0
        for char in column:
            order = order * 26 + ord(char) - ord("A") + 1
        return order
    def column_name(order):
        name = ""
        while order:
            order, letter = divmod(order - 1, 26)
            name = chr(ord("A") + letter) + name
        return name
    start, end = ordinal(start_column), ordinal(end_column)
    ensure(0 <= end - start <= 16383, "chart-workbook")
    return sheet, [column_name(column) + str(start_row) for column in range(start, end + 1)]


def write_copy(source, destination, changes):
    with ZipFile(destination, "w", ZIP_DEFLATED) as target:
        for part in source.namelist():
            payload = changes[part] if part in changes else source.read(part)
            target.writestr(part, payload)


def edit_chart(archive, slides, edit, changed=False):
    number = edit["slide"]
    _, slide, rels, _ = slide_at(slides, number)
    charts = slide.findall(".//c:chart", NS)
    ensure(len(charts) >= edit["chart"], "chart", number)
    path = related(rels, charts[edit["chart"] - 1], "chart")
    chart = xml(archive, path)
    data = chart.find("c:externalData", NS)
    plots = chart.findall(".//c:ser", NS)
    ensure(data is not None and len(plots) >= edit["series"], "chart-workbook", number)
    rels = relationships(archive, path)
    record = rels.get(data.get("{" + NS["r"] + "}id"))
    ensure(record and record[0] == "package" and record[1].lower().endswith(".xlsx"), "chart-workbook", number)
    book_path = record[1]
    plot = plots[edit["series"] - 1]
    ref = plot.find("c:val/c:numRef", NS)
    if ref is None:
        ref = plot.find("c:yVal/c:numRef", NS)
    ensure(ref is not None, "chart-workbook", number)
    sheet, cells = chart_cells(ref.findtext("c:f", "", NS))
    values = {int(pt.attrib["idx"]): pt.find("c:v", NS) for pt in ref.findall("c:numCache/c:pt", NS)}
    with ZipFile(BytesIO(archive.read(book_path))) as book:
        workbook = "xl/workbook.xml"
        sheets = xml(book, workbook).findall("s:sheets/s:sheet", NS)
        selected = next((element for element in sheets if element.get("name") == sheet), None)
        ensure(selected is not None, "chart-workbook", number)
        sheet_path = related(relationships(book, workbook), selected, "worksheet")
        table = xml(book, sheet_path)
        columns = {cell.get("r"): cell for cell in table.findall(".//s:sheetData/s:row/s:c", NS)}
        for item in edit["values"]:
            point = item["point"] - 1
            ensure(point < len(cells) and point in values, "chart-values", number)
            entry = columns.get(cells[point])
            ensure(entry is not None and entry.get("t", "n") == "n" and entry.find("s:f", NS) is None, "chart-values", number)
            cell, mark = entry.find("s:v", NS), values[point]
            before = Decimal(str(item["after" if changed else "before"]))
            ensure(cell is not None and mark is not None and Decimal(cell.text) == before == Decimal(mark.text), "chart-values", number)
            if not changed:
                cell.text = mark.text = str(item["after"])
        if changed:
            return {}
        modified = BytesIO()
        write_copy(book, modified, {sheet_path: ET.tostring(table, encoding="utf-8")})
        return {path: ET.tostring(chart, encoding="utf-8"), book_path: modified.getvalue()}


def office_pdf(deck, output, renderer):
    output.mkdir()
    env = render_environment(output, renderer)
    run([renderer, "-env:UserInstallation=" + (output / "profile").as_uri(), "--headless", "--convert-to", pdf_filter(deck), "--outdir", str(output), str(deck)], env)
    pdf = output / (deck.stem + ".pdf")
    ensure(pdf.is_file(), "render")
    return pdf


def pdf_pages(pdf, tools):
    result = run([tools["pdfinfo"], str(pdf)])
    match = re.search(r"^Pages:\s+(\d+)\s*$", result, re.MULTILINE)
    ensure(match, "render")
    return int(match[1])


def raster(pdf, prefix, tools, first, last):
    run([tools["pdftoppm"], "-f", str(first), "-l", str(last), "-scale-to", "1100", "-png", str(pdf), str(prefix)])
    pages = sorted(prefix.parent.glob(prefix.name + "-*.png"))
    ensure(len(pages) == last - first + 1 and all(page.stat().st_size > 80 for page in pages), "render")
    return [sha256(page.read_bytes()).digest() for page in pages]


def pdf_text(pdf, number, tools):
    text = run([tools["pdftotext"], "-f", str(number), "-l", str(number), "-enc", "UTF-8", str(pdf), "-"])
    return "".join(unicodedata.normalize("NFKC", text).split())


def verify(root):
    request = json.loads((root / "request.json").read_text("utf-8"))
    deck = root / "source.pptx"
    text, chart = request["textEdit"], request.get("chartEdit")
    with ZipFile(deck) as baseline:
        validate_package(baseline)
        slides = read_slides(baseline)
        for source in request.get("sources", []):
            slide_at(slides, source["slide"])
        for _, _, _, slide in slides:
            ensure(not request["requireNotes"] or slide["notes"], "notes", slide["number"])
        filename, changed_text = edit_text(slides, text)
        chart_change = edit_chart(baseline, slides, chart) if chart else {}
        changed = root / "edited.pptx"
        write_copy(baseline, changed, {filename: changed_text})
        if chart:
            edited_chart = root / "edited-chart.pptx"
            write_copy(baseline, edited_chart, chart_change)
            with ZipFile(edited_chart) as reopened:
                edit_chart(reopened, read_slides(reopened), chart, changed=True)
    with ZipFile(changed) as reopened:
        edit_text(read_slides(reopened), text, changed=True)

    result = {"slides": [part[3] for part in slides], "rendered": 0}
    available = {**tools(), "pdftotext": shutil.which("pdftotext")}
    if not all(available.values()):
        return {**result, "blocked": "renderer"}
    number = len(slides)
    rendering = root / "original"
    pdf = office_pdf(deck, rendering, available["office"])
    ensure(pdf_pages(pdf, available) == number, "render-count")
    pages = raster(pdf, rendering / "page", available, 1, number)

    preview = root / "preview.pdf"
    if preview.exists():
        try:
            matching = pdf_pages(preview, available) == number and raster(preview, rendering / "preview", available, 1, number) == pages
        except (InvalidPresentation, OSError, RuntimeError, subprocess.TimeoutExpired):
            matching = False
        ensure(matching, "preview")
    edited = office_pdf(changed, root / "edited", available["office"])
    before = "".join(unicodedata.normalize("NFKC", text["before"]).split())
    after = "".join(unicodedata.normalize("NFKC", text["after"]).split())
    ensure(before in pdf_text(pdf, text["slide"], available) and after in pdf_text(edited, text["slide"], available), "render-text", text["slide"])
    if chart:
        chart_pdf = office_pdf(edited_chart, root / "edited-chart", available["office"])
        chart_page = chart["slide"]
        ensure(raster(chart_pdf, rendering / "edited-chart", available, chart_page, chart_page)[0] != pages[chart_page - 1], "render-chart", chart_page)
    if request.get("exportPdf"):
        shutil.copyfile(pdf, root / "verified.pdf")
    return {**result, "rendered": number}


def stop(_number, _frame):
    raise KeyboardInterrupt()


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop)
    try:
        print(json.dumps(verify(Path(sys.argv[1]).resolve()), ensure_ascii=True))
    except InvalidPresentation as error:
        print(json.dumps({"issue": error.code, "slide": error.slide}))
    except (BadZipFile, ET.ParseError, KeyError, TypeError, ValueError, InvalidOperation):
        print(json.dumps({"issue": "package"}))
    except (OSError, RuntimeError, subprocess.TimeoutExpired):
        print(json.dumps({"issue": "render"}))
