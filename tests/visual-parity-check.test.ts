import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import {
  captureVisualParity,
  checkCanonicalVisualStyles,
  checkVisualTokenReferences,
  compareVisualParity,
  type VisualParitySnapshot,
} from "../scripts/visual-parity-check.ts";

async function temporary<T>(run: (directory: string) => Promise<T>) {
  const directory = await mkdtemp(path.join(tmpdir(), "selfme-visual-check-"));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
const sheetNames = [
  "tokens",
  "components",
  "capabilities",
  "project-evolution",
  "archive-manager",
  "global-search",
  "project-dialogs",
  "conversation-activity",
  "code-preview",
  "activity-approval",
  "product-experience",
  "product-outline",
  "conversation-permissions",
];
async function styleFixture(directory: string) {
  const designDirectory = path.join(directory, "design"),
    rendererDirectory = path.join(directory, "renderer");
  await mkdir(path.join(designDirectory, "styles"), { recursive: true });
  await mkdir(rendererDirectory);
  for (const name of sheetNames) {
    const css = `.${name}{border-radius:16px;color:rgb(1,2,3)}`;
    await writeFile(path.join(designDirectory, "styles", `${name}.css`), css);
    await writeFile(path.join(rendererDirectory, `design-${name}.css`), css);
  }
  await writeFile(
    path.join(rendererDirectory, "styles.css"),
    sheetNames.map((name) => `@import "./design-${name}.css";`).join("\n"),
  );
  return { designDirectory, rendererDirectory };
}

test("missing required CSS tokens fail while real inline runtime variables and explicit fallbacks remain valid", () =>
  temporary(async (rendererDirectory) => {
    await writeFile(
      path.join(rendererDirectory, "style.css"),
      ":root{--known:1px}.panel{width:var(--preview-width);height:var(--composer-height);gap:var(--known);color:var(--optional,red);border-radius:var(--unknown-radius)}",
    );
    await writeFile(
      path.join(rendererDirectory, "App.tsx"),
      'const style={"--preview-width":"480px"};document.body.style.setProperty("--composer-height","120px");',
    );
    assert.deepEqual(
      (await checkVisualTokenReferences({ rendererDirectory })).map(
        (problem) => problem.variable,
      ),
      ["--unknown-radius"],
    );
  }));

test("common CSS must exist, contain rules and load exactly once in the declared cascade", () =>
  temporary(async (directory) => {
    const fixture = await styleFixture(directory);
    const valid = await checkCanonicalVisualStyles(fixture);
    assert.deepEqual(
      [valid.missing, valid.different, valid.importProblems],
      [[], [], []],
    );
    assert.equal(valid.checked.length, sheetNames.length);
    await writeFile(
      path.join(fixture.rendererDirectory, "design-global-search.css"),
      "/* no shared rules */",
    );
    assert.deepEqual((await checkCanonicalVisualStyles(fixture)).different, [
      "design-global-search.css",
    ]);
    const imports = sheetNames
      .filter((name) => name !== "archive-manager")
      .reverse();
    imports.push("components");
    await writeFile(
      path.join(fixture.rendererDirectory, "styles.css"),
      imports.map((name) => `@import "./design-${name}.css";`).join("\n"),
    );
    const invalid = await checkCanonicalVisualStyles(fixture);
    assert.ok(
      invalid.importProblems.some(
        (problem) =>
          problem.includes("design-archive-manager.css") &&
          problem.includes("found 0"),
      ),
    );
    assert.ok(
      invalid.importProblems.some(
        (problem) =>
          problem.includes("design-components.css") &&
          problem.includes("found 2"),
      ),
    );
    assert.ok(
      invalid.importProblems.some((problem) =>
        problem.includes("must load before"),
      ),
    );
  }));

test("standalone style validation has no private workbench dependency", () =>
  temporary(async (directory) => {
    const fixture = await styleFixture(directory);
    await rm(fixture.designDirectory, { recursive: true });
    const report = await checkCanonicalVisualStyles(fixture);
    assert.deepEqual(
      [report.missing, report.different, report.importProblems],
      [[], [], []],
    );
    assert.equal(report.sourceUnavailable.length, 0);
    await rm(path.join(fixture.rendererDirectory, "design-components.css"));
    assert.deepEqual((await checkCanonicalVisualStyles(fixture)).missing, [
      "design-components.css",
    ]);
  }));

test("computed-style and focus regressions produce differences while subpixel rounding is tolerated", () => {
  const baseline: VisualParitySnapshot = {
    schema: 1,
    label: "baseline",
    viewport: { width: 1200, height: 800, scale: 2 },
    theme: "dark",
    surfaces: {
      search: {
        title: "搜索",
        bounds: { x: 220, y: 90, width: 760, height: 520 },
        nodes: {
          root: {
            tag: "dialog",
            role: null,
            state: {},
            rect: { x: 0, y: 0, width: 760, height: 520 },
            styles: {
              "border-top-left-radius": "16px",
              "background-color": "rgb(36, 36, 36)",
            },
          },
        },
        backdrop: { "background-color": "rgba(0, 0, 0, 0.467)" },
        focus: { within: true, node: "field", tag: "input", role: "combobox" },
      },
    },
  };
  const actual = structuredClone(baseline);
  actual.surfaces.search!.bounds.width += 0.4;
  assert.deepEqual(compareVisualParity(baseline, actual), []);
  actual.surfaces.search!.nodes.root.styles["border-top-left-radius"] = "0px";
  actual.surfaces.search!.focus.within = false;
  const differences = compareVisualParity(baseline, actual);
  assert.ok(
    differences.some((problem) =>
      problem.path.endsWith(".styles.border-top-left-radius"),
    ),
  );
  assert.ok(
    differences.some((problem) => problem.path.endsWith(".focus.within")),
  );
  actual.viewport.width = 900;
  assert.deepEqual(
    compareVisualParity(baseline, actual).map((problem) => problem.path),
    ["viewport.width"],
  );
});

/** A DOM protocol fixture, not a browser or a claim of visual acceptance. */
function outlineCaptureFixture() {
  class Element {
    readonly attributes: Record<string, string>;
    readonly matchesBySelector = new Map<string, Element[]>();
    constructor(
      readonly tagName: string,
      attributes: Record<string, string> = {},
      readonly textContent = "",
    ) {
      this.attributes = { ...attributes };
    }
    getClientRects() {
      return [{}];
    }
    getBoundingClientRect() {
      return { x: 20, y: 32, width: 600, height: 420 };
    }
    getAttribute(name: string) {
      return this.attributes[name] ?? null;
    }
    querySelectorAll(selector: string) {
      return this.matchesBySelector.get(selector) ?? [];
    }
    querySelector(selector: string) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
    contains(node: Element) {
      return (
        node === this ||
        [...this.matchesBySelector.values()].some((values) =>
          values.includes(node),
        )
      );
    }
  }
  const root = new Element("SECTION", { role: "region" });
  const field = new Element("INPUT");
  const content = new Element("SECTION", { "data-outline-status": "ready" });
  const feature = new Element("DETAILS", { open: "", "data-selected": "true" });
  const review = new Element("SPAN", { "data-review-status": "issues" });
  const check = new Element("DIV", {
    "data-status": "historical",
    "data-result": "failed",
  });
  const currentCheck = new Element("DIV", {
    "data-status": "passed",
    "data-result": "passed",
  });
  const cancel = new Element("BUTTON", { "data-outline-cancel": "" });
  const coverage = new Element("P");
  const action = new Element("BUTTON", {
    "data-outline-action": "modify",
    disabled: "",
  });
  const heading = new Element("H2", {}, "Field Notes");
  const entry = new Element("BUTTON", { "aria-current": "page" });
  const symbol = new Element("USE", { href: "#icon-list" });
  entry.matchesBySelector.set("use", [symbol]);
  root.matchesBySelector.set("h1,h2", [heading]);
  root.matchesBySelector.set("#product-outline-project", [heading]);
  root.matchesBySelector.set(".product-outline", [content]);
  root.matchesBySelector.set(".product-outline-search-field input", [field]);
  root.matchesBySelector.set(".product-outline-feature", [feature]);
  root.matchesBySelector.set(".product-outline-review", [review]);
  root.matchesBySelector.set(".product-outline-check", [check, currentCheck]);
  root.matchesBySelector.set("[data-outline-cancel]", [cancel]);
  root.matchesBySelector.set(".product-outline-coverage", [coverage]);
  root.matchesBySelector.set("[data-outline-action]", [action]);
  const roots = new Map([
    ["#product-outline-workspace", [root]],
    ['[data-project-outline][aria-current="page"]', [entry]],
  ]);
  const context = {
    document: {
      fonts: { ready: Promise.resolve() },
      documentElement: {
        getBoundingClientRect() {},
        dataset: { theme: "dark" },
      },
      getAnimations: () => [],
      querySelectorAll: (selector: string) => roots.get(selector) ?? [],
      activeElement: field,
    },
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      getPropertyValue: (name: string) =>
        name === "color" ? "rgb(1, 2, 3)" : "",
    }),
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 2,
  };
  const evaluate = async <T>(expression: string): Promise<T> =>
    runInNewContext(expression, context);
  return { roots, review, entry, symbol, evaluate };
}

test("outline parity samples non-modal evidence, historical results, disabled actions and project-icon state", async () => {
  const fixture = outlineCaptureFixture();
  const first = await captureVisualParity(fixture.evaluate, {
    surface: "outline",
  });
  const surface = first.surfaces.outline!;
  assert.equal(surface.title, "Field Notes");
  assert.equal(surface.focus.within, true);
  assert.equal(surface.nodes.content.state["data-outline-status"], "ready");
  assert.equal(surface.nodes["feature:0"].state.open, "");
  assert.equal(surface.nodes["review:0"].state["data-review-status"], "issues");
  assert.equal(surface.nodes["check:0"].state["data-status"], "historical");
  assert.equal(surface.nodes["check:0"].state["data-result"], "failed");
  assert.equal(surface.nodes["check:1"].state["data-status"], "passed");
  assert.equal(surface.nodes.cancel.tag, "button");
  assert.equal(surface.nodes.coverage.tag, "p");
  assert.equal(surface.nodes["action:0"].state.disabled, "");
  fixture.review.attributes["data-review-status"] = "passed";
  const changed = await captureVisualParity(fixture.evaluate, {
    surface: "outline",
  });
  assert.ok(
    compareVisualParity(first, changed).some((difference) =>
      difference.path.endsWith("state.data-review-status"),
    ),
  );

  const entry = await captureVisualParity(fixture.evaluate, {
    surface: "outline-entry",
  });
  assert.equal(
    entry.surfaces["outline-entry"]!.nodes.root.state["aria-current"],
    "page",
  );
  assert.equal(
    entry.surfaces["outline-entry"]!.nodes.symbol.state.href,
    "#icon-list",
  );
  fixture.symbol.attributes.href = "#icon-home";
  const otherIcon = await captureVisualParity(fixture.evaluate, {
    surface: "outline-entry",
  });
  assert.ok(
    compareVisualParity(entry, otherIcon).some((difference) =>
      difference.path.endsWith("state.href"),
    ),
  );
});

test("a requested outline surface cannot pass by being absent from both implementations", async () => {
  const fixture = outlineCaptureFixture();
  fixture.roots.delete("#product-outline-workspace");
  await assert.rejects(
    captureVisualParity(fixture.evaluate, { surface: "outline" }),
    /Required visual surface is not visible: outline/,
  );
  const unrequested = await captureVisualParity(fixture.evaluate);
  assert.equal(unrequested.surfaces.outline, null);
});
