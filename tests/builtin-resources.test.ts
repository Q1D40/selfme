import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { Store } from "../packages/engine/src/store.ts";
import { CapabilityService } from "../packages/engine/src/capabilities.ts";
import { capabilityResourceRoot } from "../packages/engine/src/capability-resources.ts";

const root = path.resolve("resources/capabilities/plugins");
const file = (name: string) => path.join(root, name);
const run = (name: string, args: string[]) =>
  JSON.parse(
    execFileSync(process.execPath, [file(name), ...args], { encoding: "utf8" }),
  );
const python = process.env.SELFME_TEST_PYTHON ?? "python3";
const hasPython = spawnSync(python, ["--version"]).status === 0;
async function scratch() {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "selfme-builtin-packs-"),
  );
  return {
    directory,
    close: () => rm(directory, { recursive: true, force: true }),
  };
}

test("CSV profiling keeps identifiers, quoted separators and line breaks without changing sources", async () => {
  const module = await import(
    pathToFileURL(file("data-analysis/scripts/table_profile.mjs")).href
  );
  const source = file("data-analysis/assets/orders.csv"),
    bytes = await readFile(source);
  const rows = module.parseDelimited(bytes.toString("utf8"));
  assert.equal(rows.length, 7);
  assert.equal(rows[1][0], "0001");
  assert.equal(rows[1][1], "001");
  assert.equal(rows[1][6], "首单, 含税");
  assert.equal(rows[4][6], "退款说明\n需要保留换行");
  assert.deepEqual(module.parseDelimited(module.encodeDelimited(rows)), rows);
  const report = run("data-analysis/scripts/table_profile.mjs", [source]);
  assert.equal(report.records, 6);
  assert.equal(report.columns[0].numericCandidates, 0);
  assert.equal(report.columns[3].missing, 1);
  assert.deepEqual(await readFile(source), bytes);
  // The specified business example is checked independently in integer cents.
  const unique = [
    ...new Map(rows.slice(1).map((row: string[]) => [row[0], row])).values(),
  ] as string[][];
  const paid = unique.filter((row) => row[4] === "paid");
  const cents = paid.map((row) => BigInt(row[3].replace(".", "")));
  assert.equal(unique.length, 5);
  assert.equal(paid.length, 2);
  assert.equal(
    cents.reduce((a, b) => a + b),
    20050n,
  );
});

test("tabular parsing rejects malformed and ragged input; names, null-like text and large identifiers stay distinct", async () => {
  const { parseDelimited, encodeDelimited, profileTable } = await import(
    pathToFileURL(file("data-analysis/scripts/table_profile.mjs")).href
  );
  assert.throws(() => parseDelimited('a\n"open'), /Unclosed/);
  assert.throws(() => parseDelimited('a\n"x"z'), /Unexpected/);
  assert.throws(
    () => profileTable(parseDelimited("a,b\n1,2,3")),
    /column count/,
  );
  assert.equal(
    encodeDelimited([['a,"b', "line\nbreak"]]),
    '"a,""b","line\nbreak"\r\n',
  );
  const report = profileTable(
    parseDelimited("x,x,amount\n001,NA,2\n9007199254740993,null,\n"),
  );
  assert.equal(report.columns[0].duplicateName, true);
  assert.equal(report.columns[0].numericCandidates, 0);
  assert.equal(report.columns[1].missing, 0);
  assert.equal(report.columns[2].missing, 1);
});

test("CSV tool honors explicit delimiters and encoding and rejects invalid bytes", async () => {
  const f = await scratch();
  try {
    const source = path.join(f.directory, "中文.tsv");
    await writeFile(
      source,
      Buffer.from("\ufeff编号\t数量\r\n001\t2\r\n", "utf16le"),
    );
    const report = run("data-analysis/scripts/table_profile.mjs", [
      source,
      "--encoding",
      "utf-16le",
    ]);
    assert.equal(report.columns[0].name, "编号");
    assert.equal(report.columns[0].numericCandidates, 0);
    assert.equal(report.records, 1);
    const wrong = spawnSync(
      process.execPath,
      [file("data-analysis/scripts/table_profile.mjs"), source],
      { encoding: "utf8" },
    );
    assert.notEqual(wrong.status, 0);
  } finally {
    await f.close();
  }
});

test("workspace inventory reports actual package commands without running them or following symlinks", async () => {
  const f = await scratch();
  try {
    await mkdir(path.join(f.directory, "apps/web"), { recursive: true });
    await mkdir(path.join(f.directory, "node_modules/hidden"), {
      recursive: true,
    });
    await writeFile(
      path.join(f.directory, "package.json"),
      JSON.stringify({
        name: "example",
        packageManager: "pnpm@10",
        workspaces: ["apps/*"],
        scripts: { test: "node would-run.mjs" },
      }),
    );
    await writeFile(
      path.join(f.directory, "apps/web/package.json"),
      JSON.stringify({ name: "web" }),
    );
    await writeFile(
      path.join(f.directory, "node_modules/hidden/package.json"),
      '{"name":"do-not-read"}',
    );
    await writeFile(
      path.join(f.directory, ".env"),
      "DO_NOT_READ=secret-example",
    );
    await symlink(
      path.join(f.directory, "apps/web"),
      path.join(f.directory, "alias"),
      "dir",
    );
    const report = run("software-engineering/scripts/workspace_inventory.mjs", [
      f.directory,
    ]);
    assert.deepEqual(
      report.manifests.map((m: { path: string }) => m.path),
      ["apps/web/package.json", "package.json"],
    );
    assert.equal(report.manifests[1].scripts.test, "node would-run.mjs");
    assert.equal(report.truncated, false);
    assert.ok(
      report.skipped.some((s: { reason: string }) => s.reason === "symlink"),
    );
    assert.ok(!JSON.stringify(report).includes("secret-example"));
  } finally {
    await f.close();
  }
});

test("delivery manifests detect changed, missing and escaping files without modifying them", async () => {
  const f = await scratch();
  try {
    const delivery = path.join(f.directory, "delivery");
    await mkdir(delivery);
    await writeFile(path.join(delivery, "应用.zip"), "release-content");
    const manifest = run("quality-delivery/scripts/file_manifest.mjs", [
      delivery,
      "应用.zip",
    ]);
    const json = path.join(f.directory, "manifest.json");
    await writeFile(json, JSON.stringify(manifest));
    assert.equal(
      run("quality-delivery/scripts/file_manifest.mjs", [
        delivery,
        "--verify",
        json,
      ]).matches,
      true,
    );
    await writeFile(path.join(delivery, "应用.zip"), "changed-content");
    const mismatch = spawnSync(
      process.execPath,
      [
        file("quality-delivery/scripts/file_manifest.mjs"),
        delivery,
        "--verify",
        json,
      ],
      { encoding: "utf8" },
    );
    assert.equal(mismatch.status, 1);
    assert.equal(JSON.parse(mismatch.stdout).checks[0].matches, false);
    await rm(path.join(delivery, "应用.zip"));
    const missing = spawnSync(
      process.execPath,
      [
        file("quality-delivery/scripts/file_manifest.mjs"),
        delivery,
        "--verify",
        json,
      ],
      { encoding: "utf8" },
    );
    assert.equal(JSON.parse(missing.stdout).checks[0].matches, false);
    await symlink(json, path.join(delivery, "escape.json"));
    const escape = spawnSync(
      process.execPath,
      [
        file("quality-delivery/scripts/file_manifest.mjs"),
        delivery,
        "escape.json",
      ],
      { encoding: "utf8" },
    );
    assert.equal(escape.status, 1);
    assert.match(escape.stderr, /outside/);
  } finally {
    await f.close();
  }
});

test(
  "static HTML precheck reports missing labels and references without claiming runtime verification",
  { skip: !hasPython },
  async () => {
    const f = await scratch();
    try {
      const source = path.join(f.directory, "界面.html");
      await writeFile(
        source,
        '<html lang="zh"><label for="q">查找</label><input id="q"><img alt=""></html>',
      );
      const clean = spawnSync(
        python,
        [file("design-studio/scripts/audit_html.py"), source],
        { encoding: "utf8" },
      );
      assert.equal(clean.status, 0, clean.stderr);
      assert.equal(JSON.parse(clean.stdout).scope, "static-html-only");
      assert.ok(JSON.parse(clean.stdout).requiresRuntimeReview.length > 0);
      await writeFile(
        source,
        '<html><input id="q"><input id="q" aria-describedby="missing"><img></html>',
      );
      const broken = spawnSync(
        python,
        [file("design-studio/scripts/audit_html.py"), source],
        { encoding: "utf8" },
      );
      assert.equal(broken.status, 1, broken.stderr);
      const codes = JSON.parse(broken.stdout).findings.map(
        (v: { code: string }) => v.code,
      );
      for (const expected of [
        "duplicate-or-empty-id",
        "document-language",
        "control-label-needs-review",
        "missing-aria-target",
        "image-alt-missing",
      ])
        assert.ok(codes.includes(expected));
    } finally {
      await f.close();
    }
  },
);

test("resource paths remain real outside ASAR on macOS and Windows and unchanged in development", () => {
  assert.equal(
    capabilityResourceRoot(
      "/Applications/SelfMe.app/Contents/Resources/app.asar/dist/desktop",
      path.posix,
    ),
    "/Applications/SelfMe.app/Contents/Resources/app.asar.unpacked/dist/capabilities",
  );
  assert.equal(
    capabilityResourceRoot(
      "C:\\Program Files\\SelfMe\\resources\\app.asar\\dist\\desktop",
      path.win32,
    ),
    "C:\\Program Files\\SelfMe\\resources\\app.asar.unpacked\\dist\\capabilities",
  );
  assert.equal(
    capabilityResourceRoot("/code/app/dist/desktop", path.posix),
    "/code/app/dist/capabilities",
  );
  assert.equal(
    capabilityResourceRoot("/code/app.asar.unpacked/dist/desktop", path.posix),
    "/code/app.asar.unpacked/dist/capabilities",
  );
});

test(
  "local document renderer handles DOCX, PPTX and partial PDF output without overwriting source or existing evidence",
  { skip: !hasPython, timeout: 120000 },
  async (t) => {
    const renderer = file("documents/scripts/render_document.py");
    const check = spawnSync(python, [renderer, "--check"], {
      encoding: "utf8",
    });
    assert.equal(check.status, 0, check.stderr);
    const tools = JSON.parse(check.stdout);
    if (
      !tools.office ||
      !tools.pdfinfo ||
      !tools.pdftoppm ||
      spawnSync(python, ["-c", "import docx, pptx"]).status !== 0
    ) {
      t.skip(
        "This independent render exercise needs local LibreOffice, Poppler, python-docx and python-pptx.",
      );
      return;
    }
    const f = await scratch();
    try {
      const fixture = [
        "from pathlib import Path",
        "from docx import Document",
        "from docx.oxml.ns import qn",
        "from pptx import Presentation",
        "import sys",
        "root = Path(sys.argv[1])",
        "doc = Document()",
        "fonts = doc.styles['Normal'].element.get_or_add_rPr().get_or_add_rFonts()",
        "fonts.set(qn('w:eastAsia'), 'Songti SC')",
        "fonts.attrib.pop(qn('w:eastAsiaTheme'), None)",
        "doc.add_heading('中文数据报告', 0); doc.add_paragraph('保留订单 0001，金额 200.50。'); doc.add_page_break(); doc.add_heading('独立核对', 1); doc.add_paragraph('来源保持不变。'); doc.save(root / 'report.docx')",
        "deck = Presentation()",
        "for title in ['分析结论', '核对依据']:",
        " slide = deck.slides.add_slide(deck.slide_layouts[0]); slide.shapes.title.text = title",
        "deck.save(root / 'report.pptx')",
      ].join("\n");
      execFileSync(python, ["-c", fixture, f.directory]);
      const original = await readFile(path.join(f.directory, "report.docx"));
      for (const ext of ["docx", "pptx"]) {
        const out = path.join(f.directory, ext);
        const result = JSON.parse(
          execFileSync(
            python,
            [
              renderer,
              path.join(f.directory, "report." + ext),
              "--output",
              out,
            ],
            { encoding: "utf8", timeout: 60000 },
          ),
        );
        assert.equal(result.renderedPages, 2);
        assert.equal(result.complete, true);
        assert.equal(result.reviewed, false);
        assert.deepEqual(
          (await readFile(path.join(out, result.images[0]))).subarray(1, 4),
          Buffer.from("PNG"),
        );
        if (ext === "docx" && process.platform === "darwin") {
          const match = spawnSync(
            "fc-match",
            ["-f", "%{family}", "Songti SC"],
            { encoding: "utf8" },
          );
          if (match.status === 0 && /Songti SC/.test(match.stdout)) {
            const fonts = spawnSync(
              "pdffonts",
              [path.join(out, "rendered.pdf")],
              { encoding: "utf8" },
            );
            assert.equal(fonts.status, 0, fonts.stderr);
            assert.match(
              fonts.stdout,
              /Songti/i,
              "the actual installed CJK face must survive the PDF export; extracted text alone can conceal missing glyphs",
            );
          }
        }
      }
      const limited = path.join(f.directory, "pdf-limited");
      const sourcePdf = path.join(f.directory, "docx/rendered.pdf");
      const partial = JSON.parse(
        execFileSync(
          python,
          [renderer, sourcePdf, "--output", limited, "--max-pages", "1"],
          { encoding: "utf8", timeout: 30000 },
        ),
      );
      assert.equal(partial.pages, 2);
      assert.equal(partial.renderedPages, 1);
      assert.equal(partial.complete, false);
      const again = spawnSync(
        python,
        [renderer, sourcePdf, "--output", limited],
        { encoding: "utf8" },
      );
      assert.equal(again.status, 1);
      assert.match(again.stderr, /already exists/);
      assert.deepEqual(
        await readFile(path.join(f.directory, "report.docx")),
        original,
      );
      assert.ok(
        (await readFile(path.join(limited, partial.images[0]))).length > 1000,
      );
    } finally {
      await f.close();
    }
  },
);

test("shared pack resources are readable by declared relative links; other packages are not implicitly readable", () => {
  const store = new Store(":memory:"),
    service = new CapabilityService(store);
  try {
    const method = service.load("data-cleaning");
    assert.match(method.content, /同键冲突/);
    const script = service.load(
      "data-cleaning",
      "../../plugins/data-analysis/scripts/table_profile.mjs",
    );
    assert.match(script.content, /parseDelimited/);
    assert.ok(script.source.endsWith("table_profile.mjs"));
    const guide = service.load(
      "office-documents",
      "../../plugins/documents/references/production.md",
    );
    assert.match(guide.content, /reviewed=false/);
    assert.throws(
      () =>
        service.load(
          "data-cleaning",
          "../../plugins/documents/scripts/render_document.py",
        ),
      /目录/,
    );
  } finally {
    store.close();
  }
});
