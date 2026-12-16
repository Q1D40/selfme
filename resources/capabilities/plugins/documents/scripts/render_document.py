#!/usr/bin/env python3
"""Render a PDF, DOCX or PPTX into page PNGs using local LibreOffice and Poppler."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from xml.etree import ElementTree


def run(command, environment=None):
    result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180, env=environment or {**os.environ, "LC_ALL": "C"})
    if result.returncode:
        raise RuntimeError(f"{Path(command[0]).name} failed: {result.stderr[-1200:] or result.stdout[-1200:]}")
    return result.stdout


def render_environment(scratch, office):
    environment = {**os.environ, "LC_ALL": "C", "XDG_CACHE_HOME": str(scratch / "cache")}
    # Some headless macOS installations discover only LibreOffice's bundled
    # Latin fonts. A private per-render Fontconfig file makes installed CJK
    # fonts visible without installing fonts or changing user configuration.
    if sys.platform == "darwin" and not environment.get("FONTCONFIG_FILE"):
        directories = [Path("/System/Library/Fonts"), Path("/Library/Fonts"), Path.home() / "Library/Fonts"]
        assets = Path("/System/Library/AssetsV2")
        if assets.is_dir():
            directories.extend(assets.glob("com_apple_MobileAsset_Font*"))
        directories.append(Path("/Applications/LibreOffice.app/Contents/Resources/fonts"))
        if office:
            binary = Path(office).resolve()
            if binary.parent.name == "MacOS":
                directories.append(binary.parent.parent / "Resources/fonts")
        config = ElementTree.Element("fontconfig")
        for directory in dict.fromkeys(directories):
            if directory.is_dir():
                ElementTree.SubElement(config, "dir").text = str(directory)
        ElementTree.SubElement(config, "cachedir").text = str(scratch / "cache")
        target = scratch / "fonts.conf"
        ElementTree.ElementTree(config).write(target, encoding="utf-8", xml_declaration=True)
        environment["FONTCONFIG_FILE"] = str(target)
    return environment


def tools():
    office = shutil.which("soffice") or shutil.which("libreoffice")
    if not office:
        mac = Path("/Applications/LibreOffice.app/Contents/MacOS/soffice")
        if mac.is_file():
            office = str(mac)
    if not office and sys.platform == "win32":
        for key in ("ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"):
            if os.environ.get(key):
                windows = Path(os.environ[key]) / "LibreOffice" / "program" / "soffice.exe"
                if windows.is_file():
                    office = str(windows)
                    break
    return {"office": office, "pdfinfo": shutil.which("pdfinfo"), "pdftoppm": shutil.which("pdftoppm")}


def pdf_filter(source):
    if source.suffix.lower() == ".pptx":
        return 'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}'
    return "pdf"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path, nargs="?")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--max-pages", type=int, default=100)
    parser.add_argument("--check", action="store_true", help="Inspect available renderers without creating any files.")
    args = parser.parse_args()
    available = tools()
    if args.check:
        print(json.dumps(available, indent=2))
        return
    if not args.file or not args.output:
        parser.error("Specify an input file and --output NEW_DIRECTORY.")
    source = args.file.resolve(strict=True)
    extension = source.suffix.lower()
    if extension not in (".docx", ".pptx", ".pdf") or not source.is_file():
        raise ValueError("Supported input: .docx, .pptx and .pdf regular files.")
    if source.stat().st_size > 100 * 1024 * 1024:
        raise ValueError("Input exceeds 100 MiB.")
    if not 1 <= args.max_pages <= 500:
        raise ValueError("--max-pages must be between 1 and 500.")
    required = ["pdfinfo", "pdftoppm"] + ([] if extension == ".pdf" else ["office"])
    missing = [name for name in required if not available[name]]
    if missing:
        raise RuntimeError("Missing local rendering tools: " + ", ".join(missing) + ". Use another actual renderer, or arrange these dependencies before retrying.")
    output = args.output.absolute()
    # A new output directory prevents overwriting user documents or old evidence.
    if output.exists():
        raise ValueError("Output directory already exists; choose a new directory.")
    output.mkdir(parents=True, exist_ok=False)
    try:
        with tempfile.TemporaryDirectory(prefix="selfme-document-render-") as temp:
            scratch = Path(temp)
            environment = render_environment(scratch, available["office"])
            pdf = source
            if extension != ".pdf":
                # Independent profile: do not attach to or close the user's office process.
                run([available["office"], "-env:UserInstallation=" + (scratch / "profile").as_uri(), "--headless", "--convert-to", pdf_filter(source), "--outdir", str(scratch), str(source)], environment)
                pdf = scratch / (source.stem + ".pdf")
                if not pdf.is_file():
                    raise RuntimeError("The local office renderer did not produce a PDF.")
            info = run([available["pdfinfo"], str(pdf)], environment)
            match = re.search(r"^Pages:\s+(\d+)\s*$", info, re.MULTILINE)
            if not match:
                raise RuntimeError("Could not establish the actual PDF page count.")
            total = int(match.group(1))
            if total < 1:
                raise RuntimeError("The renderer returned no pages.")
            count = min(total, args.max_pages)
            run([available["pdftoppm"], "-f", "1", "-l", str(count), "-scale-to", "1800", "-png", str(pdf), str(output / "page")], environment)
            images = sorted(output.glob("page-*.png"))
            if len(images) != count:
                raise RuntimeError(f"Expected {count} rendered pages; found {len(images)}.")
            if extension != ".pdf":
                shutil.copyfile(pdf, output / "rendered.pdf")
            result = {"source": str(source), "pages": total, "renderedPages": len(images), "complete": len(images) == total, "images": [p.name for p in images], "renderer": "local-libreoffice-poppler" if extension != ".pdf" else "local-poppler", "reviewed": False, "note": "Rendering succeeded. Inspect the images to assess layout; page generation alone is not visual approval."}
            (output / "rendering.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            print(json.dumps({"output": str(output), **result}, ensure_ascii=False, indent=2))
    except BaseException:
        # Only this newly-created directory is owned by this invocation.
        shutil.rmtree(output)
        raise


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
