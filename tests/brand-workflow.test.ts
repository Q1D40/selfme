import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Artifact } from "../packages/contracts/src/contracts.ts";
import { verifyBrandDelivery } from "../packages/engine/src/brand-evidence.ts";
import { installedBrowser } from "../packages/engine/src/browser-policy.ts";

const svg = (body: string) =>
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">' +
  body +
  "</svg>";
function wheel(outer: string, inner: string) {
  return svg(
    `<g fill="${outer}"><circle cx="48" cy="48" r="35"/></g><circle cx="48" cy="48" r="19" fill="${inner}"/>`,
  );
}

test("brand checks verify the original marks for a repair station and reject misleading applications and variants", async (t) => {
  const cwd = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-brand-verify-")),
  );
  const artifact: Artifact = {
    id: randomUUID(),
    title: "Station signs",
    path: path.join(cwd, "board.html"),
    url: null,
    kind: "preview",
    createdAt: new Date().toISOString(),
  };
  const direction = (id: string, name: string, ink: string) => ({
    id,
    name,
    source: id + ".svg",
    mono: id + "-mono.svg",
    small: id + "-mono.svg",
    palette: [
      { role: "Main", color: ink },
      { role: "Paper", color: "#f5f1df" },
    ],
    typography: "System sans serif on maintenance tags",
  });
  const data = {
    title: "Bicycle repair station",
    board: "board.html",
    guide: "guide.md",
    material: "Safety sign with a matte finish",
    smallPx: 24,
    directions: [
      direction("wheel", "Wheel", "#124351"),
      direction("tool", "Tool", "#ac481b"),
    ],
  };
  const board = (secondSource = "tool.svg", secondSize = 84) =>
    '<img data-brand-application="wheel" src="wheel.svg" width="84" height="84" alt="Wheel">' +
    `<img data-brand-application="tool" src="${secondSource}" width="${secondSize}" height="84" alt="Tool">`;
  const save = (file: string, body: string) =>
    writeFile(path.join(cwd, file), body);
  const executablePath = installedBrowser();
  const check = () =>
    verifyBrandDelivery({
      cwd,
      manifest: "brand.json",
      artifacts: [artifact],
      active: () => true,
      english: true,
      executablePath,
    });
  try {
    const tool = (fill: string) =>
      svg(
        `<path fill="${fill}" d="m22 20 14 11 4 15-14 14-3 12 12 7 12-9 21-23 4-18-9-9-8 11-10-2-3-12z"/>`,
      );
    await Promise.all([
      save("brand.json", JSON.stringify(data)),
      save(
        "guide.md",
        "# Repair station\nWheel #124351. Tool #ac481b. Paper #f5f1df. Use system sans.",
      ),
      save("board.html", board("wheel.svg")),
      save("wheel.svg", wheel("#124351", "#f5f1df")),
      save("wheel-mono.svg", wheel("#111111", "#111111")),
      save("tool.svg", tool("#ac481b")),
      save("tool-mono.svg", tool("#111111")),
    ]);
    await assert.rejects(check(), /direction’s color SVG/);
    await save("board.html", board("tool.svg", 96));
    await assert.rejects(check(), /equal image boxes/);
    await save("board.html", board());
    const proof = await check();
    if (!executablePath) {
      assert.equal(proof.state, "blocked");
      t.diagnostic(
        "No local Chromium browser available for the render assertions",
      );
      return;
    }
    assert.equal(proof.state, "done");
    assert.equal(proof.brand?.artifactId, artifact.id);
    assert.deepEqual(
      proof.brand?.directions.map((variant) => variant.ink),
      ["#111111", "#111111"],
    );
    assert.equal(proof.brand?.smallPx, 24);
    assert.equal(proof.files.length, 7);
    await save(
      "board.html",
      '<style>[data-brand-application="tool"]{display:none}</style>' + board(),
    );
    await assert.rejects(check(), /must be visible in the comparison/);
    await save("board.html", board());
    await save("wheel-mono.svg", wheel("#111111", "#b00129"));
    await assert.rejects(check(), /one solid color/);
    await save("wheel-mono.svg", wheel("#111111", "#111111"));
    await save("tool.svg", wheel("#ac481b", "#f5f1df"));
    await save("tool-mono.svg", wheel("#111111", "#111111"));
    await assert.rejects(check(), /repeats another direction's shape/);
    await save("tool.svg", tool("#ac481b"));
    await save(
      "tool-mono.svg",
      svg(
        '<path d="M0 0h24v24z"/><image href="data:image/png;base64,iVBORw0KGgo="/>',
      ),
    );
    await assert.rejects(check(), /self-contained vector mark/);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
