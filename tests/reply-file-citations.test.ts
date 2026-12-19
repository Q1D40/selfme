import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { replyActionText } from "../apps/studio/src/remark-file-citations.ts";
import { Markdown } from "../apps/studio/src/components.tsx";
import {
  citedFileIndex,
  conversationFileSources,
  type ReplyFileSources,
} from "../apps/studio/src/reply-file-sources.ts";
import {
  LOCAL_ATTACHMENTS_HEADER,
  type UserInput,
} from "../packages/contracts/src/contracts.ts";
import { travelSamples } from "../packages/contracts/src/professional-workbench-catalog.ts";

const installed =
  "/previous install/SelfMe.app/Contents/Resources/app.asar.unpacked/dist/";
const marker = (path: string) =>
  ":codex-file-citation{path=" + JSON.stringify(path) + ' purpose="source"}';
const sources = (files: ReplyFileSources["files"]) => ({ files, open() {} });
const render = (text: string, files = sources(travelSamples)) =>
  renderToStaticMarkup(createElement(Markdown, { text, fileSources: files }));
const buttons = (html: string) =>
  [
    ...html.matchAll(
      /<button[^>]*class="message-file-source"[^>]*>([^<]*)<\/button>/g,
    ),
  ].map((match) => match[1]);

test("two adjacent native sources reopen their original travel attachments after the installation moves", () => {
  const reply = travelSamples
    .map((sample) => marker(installed + sample.path.slice("resources/".length)))
    .join("　");
  const html = render(reply);
  assert.deepEqual(
    buttons(html),
    travelSamples.map((file) => file.label),
  );
  assert.doesNotMatch(
    html,
    /codex-file-citation|app\.asar|purpose=|previous install/,
  );
  assert.deepEqual(
    buttons(render("见 " + reply.replaceAll("/dist/", "/resources/"))),
    travelSamples.map((file) => file.label),
  );
});

test("a complete citation is atomic Markdown and an unfinished source never exposes its attributes", () => {
  const folder = "/selected/";
  const name = 'a_[part]*{2} "draft".pdf';
  const token = marker(folder + name);
  assert.deepEqual(buttons(render(token, sources([folder + name]))), [
    "a_[part]*{2} &quot;draft&quot;.pdf",
  ]);
  for (const end of [
    ":codex-file-citation{",
    ':codex-file-citation{path="/tmp/abc}',
    token.slice(0, -1),
  ]) {
    assert.doesNotMatch(
      render("正在核对 " + end),
      /codex-file-citation|path=|\/tmp|draft/,
    );
  }
  assert.equal(
    replyActionText("**见** " + token + " 或 " + marker("/tmp/note.txt")),
    "**见** " + name + " 或 note.txt",
  );
  assert.equal(
    replyActionText("a `" + token + "`\n\n```\n" + token + "\n```"),
    "a `" + token + "`\n\n```\n" + token + "\n```",
  );
  assert.equal(replyActionText("正在核对 " + token.slice(0, -1)), "正在核对 ");
  const literal = render(
    "\x60" + token + "\x60\n\n\x60\x60\x60txt\n" + token + "\n\x60\x60\x60",
  );
  assert.equal(literal.match(/:codex-file-citation/g)?.length, 2);
  assert.deepEqual(buttons(literal), []);
  assert.match(
    renderToStaticMarkup(createElement(Markdown, { text: token })),
    /:codex-file-citation/,
  );
});

test("regular Markdown links from any agent keep the author's label and use a selected attachment", () => {
  const html = render(
    "[对照材料](</my files/a%20b.pdf>) [网页](https://example.org/a.pdf)",
    sources(["/my files/a b.pdf"]),
  );
  assert.deepEqual(buttons(html), ["对照材料"]);
  assert.match(html, /href="https:\/\/example\.org\/a\.pdf"/);
  assert.doesNotMatch(html, /my.files/);
  const local = render(
    marker("file:///old/%E6%97%85%E9%80%94.pdf"),
    sources([]),
  );
  assert.match(local, /旅途\.pdf/);
  assert.doesNotMatch(local, /\/old\//);
  assert.equal(citedFileIndex("C:/My Files/a.pdf", ["C:\\My Files\\a.pdf"]), 0);
  assert.equal(
    citedFileIndex("file:///C:/My%20Files/a.pdf", ["C:\\My Files\\a.pdf"]),
    0,
  );
  const unc = "\\\\server\\docs\\a.pdf";
  assert.deepEqual(
    buttons(
      render(
        marker(unc) + " " + ':codex-file-citation{path="' + unc + '"}',
        sources([unc]),
      ),
    ),
    ["a.pdf", "a.pdf"],
  );
});

test("unmatched or ambiguous native sources are plain filenames and cannot select unrelated files", () => {
  const files = sources(["/one/相同.pdf", "/two/相同.pdf", ...travelSamples]);
  const texts = [
    marker("相同.pdf"),
    marker("/unrelated/相同.pdf"),
    marker("/outside/" + travelSamples[0].label),
    marker("/one/../two/相同.pdf"),
    marker("https://example.org/相同.pdf"),
  ];
  for (const ref of texts) {
    const html = render(ref, files);
    assert.deepEqual(buttons(html), []);
    assert.doesNotMatch(
      html,
      /codex-file-citation|unrelated|outside|example\.org/,
    );
  }
  assert.match(render(texts[0], files), /相同\.pdf/);
  assert.deepEqual(buttons(render(marker("/two/相同.pdf"), files)), [
    "相同.pdf",
  ]);
  assert.deepEqual(buttons(render(marker(travelSamples[0].label))), [
    travelSamples[0].label,
  ]);
  const differentNames = ["/docs/e\u0301.pdf", "/docs/é.pdf"];
  assert.equal(citedFileIndex(differentNames[1], differentNames), 1);
  assert.equal(citedFileIndex("é.pdf", differentNames), -1);
});

test("source history combines delivered samples and local attachments across turns and keeps the first delivery", () => {
  const input = (
    createdAt: string,
    delivery: UserInput["delivery"],
  ): UserInput => ({
    id: createdAt,
    runId: "run",
    delivery,
    revision: 1,
    kind: "goal",
    createdAt,
    text: "核对" + LOCAL_ATTACHMENTS_HEADER + '- "/local/notes.txt"',
    sampleMaterials: travelSamples,
  });
  const first = "2026-01-01T00:00:00.000Z",
    later = "2026-01-02T00:00:00.000Z";
  const selected = conversationFileSources([
    {
      inputs: [
        input(later, "delivered"),
        {
          ...input(first, "queued"),
          text: "",
          sampleMaterials: [
            { kind: "file", label: "尚未发送", path: "/queued" },
          ],
        },
      ],
    },
    { inputs: [input(first, "delivered")] },
  ]);
  assert.deepEqual(
    selected.map((entry) => entry.file),
    [...travelSamples, "/local/notes.txt"],
  );
  assert.ok(selected.every((entry) => entry.since === first));
});
