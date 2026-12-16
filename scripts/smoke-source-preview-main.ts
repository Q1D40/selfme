import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { app, BrowserWindow } from "electron";

const directory = process.env.SELFME_SOURCE_PREVIEW_DATA;
assert.ok(
  directory,
  "Source preview checks require an isolated test directory.",
);
app.setPath("userData", path.join(directory, "electron"));
let window: BrowserWindow | undefined;
const checks: string[] = [];
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function checked(value: string) {
  checks.push(value);
}
async function evaluate<T>(code: string): Promise<T> {
  return window!.webContents.executeJavaScript(code);
}
async function settle() {
  await evaluate(
    "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
  await delay(35);
}
async function open(index: number) {
  await evaluate(`window.previewTest.open(${index})`);
  await settle();
}
async function state() {
  return evaluate<{ active: string; paths: string[]; visible: boolean }>(
    "window.previewTest.state()",
  );
}
async function metrics() {
  return evaluate<{
    header: number;
    codeTop: number;
    codeLeft: number;
    vertical: boolean;
    horizontal: boolean;
    located: boolean;
    numbers: string[];
    description: string;
    filename: string;
  }>(`(() => {
    const code = document.querySelector('.code-preview-scroll'), header = document.querySelector('.code-preview-header'), anchor = document.querySelector('[data-code-preview-anchor]');
    const c = code.getBoundingClientRect(), a = anchor?.getBoundingClientRect();
    return { header: header.getBoundingClientRect().top, codeTop: code.scrollTop, codeLeft: code.scrollLeft, vertical: code.scrollHeight > code.clientHeight, horizontal: code.scrollWidth > code.clientWidth,
      located: !!a && a.top >= c.top && a.bottom <= c.bottom, numbers: [...document.querySelectorAll('.code-preview-line[data-evidence]')].map(e => e.dataset.line), description: document.querySelector('.code-preview-description')?.textContent, filename: document.querySelector('.code-preview-filename').textContent };
  })()`);
}
async function activeCloseVisible() {
  return evaluate<boolean>(`(() => { const strip = document.querySelector('.preview-tabs'), tab = strip.querySelector('.preview-tab[data-active="true"]'), close = tab.querySelector('.preview-tab-close');
    const s = strip.getBoundingClientRect(), t = tab.getBoundingClientRect(), c = close.getBoundingClientRect(); return c.width === 24 && c.right <= s.right + 1 && t.left >= s.left - 1 && t.right <= s.right + 1;
  })()`);
}

void app.whenReady().then(async () => {
  app.dock?.hide();
  try {
    window = new BrowserWindow({
      width: 480,
      height: 680,
      show: false,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    assert.ok(process.env.SELFME_SOURCE_PREVIEW_HTML);
    await window.loadFile(process.env.SELFME_SOURCE_PREVIEW_HTML);
    await evaluate(
      `window.previewFixture = ${await readFile(path.join(directory, "sources.json"), "utf8")}`,
    );
    for (let i = 0; i < 100 && !(await evaluate("!!window.previewTest")); i++)
      await delay(20);
    await open(0);
    let first = await metrics();
    assert.ok(
      first.vertical && first.horizontal && first.located,
      JSON.stringify(first),
    );
    assert.deepEqual(first.numbers, ["100"]);
    assert.equal(first.description, "关键词搜索实现");
    assert.equal(first.filename, "long-source-preview-component.ts");
    assert.equal(
      await evaluate("document.querySelector('.preview-tab-name').textContent"),
      "long-source-preview-component.ts",
    );
    checked(
      "full saved source uses its filename and highlights the actual quoted line",
    );

    await evaluate(
      "(() => { const e=document.querySelector('.code-preview-scroll'); e.scrollTop=500; e.scrollLeft=180; e.dispatchEvent(new Event('scroll')); })()",
    );
    await settle();
    const reading = await metrics();
    assert.equal(reading.header, first.header);
    assert.equal(reading.codeTop, 500);
    assert.equal(reading.codeLeft, 180);
    await open(2);
    await evaluate("window.previewTest.select(0)");
    await settle();
    first = await metrics();
    assert.equal(first.codeTop, 500, JSON.stringify(first));
    assert.equal(first.codeLeft, 180);
    checked(
      "code scrolls on both axes while identity stays fixed, and both positions survive tab switching",
    );

    await open(1);
    assert.equal((await state()).paths.length, 2);
    first = await metrics();
    assert.ok(first.located);
    assert.deepEqual(first.numbers, ["320"]);
    assert.equal(first.codeLeft, 0);
    assert.equal(first.description, "导出实现");
    checked(
      "another feature quote reuses the same versioned file tab and explicitly relocates its evidence",
    );

    await open(3);
    assert.equal((await state()).paths.length, 3);
    const labels = await evaluate<string[]>(
      "[...document.querySelectorAll('.preview-tab-button')].map(e=>e.getAttribute('aria-label'))",
    );
    assert.equal(new Set(labels).size, labels.length);
    assert.equal(
      await evaluate(
        "document.querySelectorAll('.preview-tab-version').length",
      ),
      2,
    );
    assert.match(labels[0]!, /client\/src/);
    assert.match(labels[1]!, /server\/src/);
    checked(
      "same names gain distinguishing parent paths and the same saved file at two versions has visible version labels",
    );

    await evaluate("window.previewTest.extra(9)");
    await settle();
    for (const theme of ["light", "dark"]) {
      await evaluate(
        `document.documentElement.dataset.theme=${JSON.stringify(theme)}`,
      );
      for (const width of [360, 480, 860]) {
        window.setSize(width, 680);
        await settle();
        assert.ok(
          await activeCloseVisible(),
          `${theme}/${width}: active close is clipped`,
        );
      }
    }
    checked(
      "active tabs keep their independent close control visible in both themes at 360, 480 and 860 pixels",
    );

    await evaluate(
      "document.querySelector('[aria-label=\"所有预览标签\"]').click()",
    );
    await settle();
    const selectedBefore = (await state()).active,
      lengthBefore = (await state()).paths.length;
    assert.ok(
      await evaluate(
        "document.querySelector('.selfme-preview-menu .preview-menu-close') instanceof HTMLButtonElement",
      ),
    );
    await evaluate(
      "document.querySelector('.selfme-preview-menu .preview-menu-close').click()",
    );
    await settle();
    assert.equal((await state()).paths.length, lengthBefore - 1);
    assert.equal((await state()).active, selectedBefore);
    assert.ok(
      await evaluate("document.activeElement.matches('.preview-menu-close')"),
    );
    checked(
      "overflow entries close inactive tabs directly without selecting them and keep keyboard focus in the menu",
    );

    await evaluate(
      "document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}))",
    );
    await open(4);
    assert.equal(
      await evaluate(
        "document.querySelector('.code-preview').dataset.codePreviewScope",
      ),
      "excerpt",
    );
    assert.equal(
      await evaluate(
        "document.querySelectorAll('.code-preview-line[data-line]').length",
      ),
      0,
    );
    assert.match(
      await evaluate<string>(
        "document.querySelector('.code-preview-context').textContent",
      ),
      /原文件行号不可用/,
    );
    checked(
      "unavailable historical files show an explicit excerpt without invented original line numbers",
    );

    while ((await state()).paths.length) {
      await evaluate(
        "document.querySelector('.preview-tab[data-active=\"true\"] .preview-tab-close').click()",
      );
      await settle();
    }
    assert.equal((await state()).visible, false);
    checked("closing the last tab also closes the preview panel");
    await evaluate("window.previewTest.probePaths(220)");
    await settle();
    async function pathMetrics() {
      return evaluate<
        Array<{
          text: string;
          full: string;
          display: string;
          filename: string;
          fits: boolean;
        }>
      >(`Array.from(document.querySelectorAll('#path-probes [data-path-display]')).map(node => ({
        text: node.textContent, full: node.title, display: JSON.parse(node.dataset.pathDisplay).displayPath,
        filename: node.querySelector('[data-path-part="filename"]').textContent,
        fits: [...node.children].every(child => child.scrollWidth <= child.clientWidth + 1)
      }))`);
    }
    let paths = await pathMetrics();
    assert.equal(paths.length, 5);
    assert.ok(
      paths.every((path) => path.fits),
      JSON.stringify(paths),
    );
    assert.ok(paths[0]!.text.startsWith("…"), JSON.stringify(paths));
    assert.ok(paths[0]!.text.endsWith("/components/Editor.tsx"));
    assert.ok(paths[1]!.text.startsWith("client/"));
    assert.ok(paths[2]!.text.startsWith("server/"));
    assert.notEqual(paths[1]!.text, paths[2]!.text);
    assert.match(paths[3]!.filename, /\.test\.tsx$/);
    assert.equal(paths[4]!.text, "src\\components\\Editor.tsx");
    const fullPaths = paths.map((path) => path.full);
    await evaluate("window.previewTest.resizePaths(140)");
    await settle();
    paths = await pathMetrics();
    assert.ok(
      paths.every((path) => path.fits),
      JSON.stringify(paths),
    );
    assert.ok(paths[1]!.text.startsWith("client/"));
    assert.ok(paths[2]!.text.startsWith("server/"));
    assert.ok(paths[3]!.filename.isWellFormed());
    assert.match(paths[3]!.filename, /\.test\.tsx$/);
    await evaluate("window.previewTest.resizePaths(900)");
    await settle();
    paths = await pathMetrics();
    assert.ok(
      paths.every((path) => path.text === path.display),
      JSON.stringify(paths),
    );
    assert.deepEqual(
      paths.map((path) => path.full),
      fullPaths,
    );
    checked(
      "cloned paths remeasure on resize, remove common roots, preserve nearby directories and distinguishing branches, retain Unicode filenames and extensions, and keep original full paths",
    );
    console.log(JSON.stringify({ sourcePreview: true, checks }));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    window?.destroy();
    app.quit();
  }
});
