import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  manualManifestSchema,
  type ManualChange,
  type ManualEdition,
  type ManualManifest,
  type ManualReceipt,
  type ManualStepEvidence,
} from "../../contracts/src/manual-workflow.ts";
import type { PrototypeStep } from "../../contracts/src/prototype-workflow.ts";
import type { BrowserService } from "./browser.ts";
import { workflowFile, workflowFingerprint } from "./workflow-evidence.ts";
import { publicWalkthroughURL } from "./public-walkthrough.ts";

const pictureBudget = 8 * 1024 * 1024;
const digest = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

export function manualFormat() {
  return {
    instructions: [
      "Create a local JSON manifest and record it as the only file for manual-delivery or manual-update. The verification generates the self-contained HTML guide at guide; do not write it yourself.",
      "Set entry to the public product URL provided by the user, or to the actual local HTML build inside the working folder. Only local builds list assets. The online walkthrough uses an isolated browser, loads public resources and observes browser-local interactions. Test use cases that would submit or change server data in an appropriate local test build. Never substitute a copied page or a different URL for the user's product.",
      "For an online guide, version may be omitted when the page has no visible version. Set uiLocale when you observed labels in a language other than the guide's language, for example en-US. Use description with role and name, or the exact DOM id, to disambiguate repeated names. Use expect_text with a target and contains:true for changing feedback such as match counters.",
      "Use the reader's actual sequence. Assert a visible ready state before operating a page that loads content asynchronously. Mention the exact visible label in the instruction for every action. Use focused before or after captures, one per step. End every step checking an actual visible result or field value. Use versionMarker only for the exact visible text containing the version. List any unverified paths separately.",
      "For an update, use the same assignment, preserve existing step IDs and prior guide files, supply the newer product and a different output path, and rerun the complete documented path. Register each generated guide as a file artifact. When evidence only supports drafting, deliver the draft and identify what still needs a walkthrough.",
    ],
    schema: z.toJSONSchema(manualManifestSchema, {
      target: "draft-7",
      io: "input",
    }),
  };
}

function changedSteps(
  previous: ManualStepEvidence[],
  current: ManualStepEvidence[],
): ManualChange[] {
  const beforeById = new Map(previous.map((step) => [step.id, step]));
  const afterById = new Map(current.map((step) => [step.id, step]));
  const oldOrder = previous
    .filter((step) => afterById.has(step.id))
    .map((step) => step.id);
  const newOrder = current
    .filter((step) => beforeById.has(step.id))
    .map((step) => step.id);
  const reordered = new Set(
    newOrder.filter((id, index) => id !== oldOrder[index]),
  );

  const changes = current.flatMap<ManualChange>((step) => {
    const before = beforeById.get(step.id);
    if (!before) return [{ id: step.id, title: step.title, kinds: ["added"] }];
    const kinds: ManualChange["kinds"] = [];
    const controls =
      JSON.stringify(before.controls) !== JSON.stringify(step.controls)
        ? { before: before.controls, after: step.controls }
        : undefined;
    if (
      before.title !== step.title ||
      before.instruction !== step.instruction ||
      before.picture !== step.picture
    )
      kinds.push("text");
    if (before.actionsDigest !== step.actionsDigest) kinds.push("operations");
    if (JSON.stringify(before.outcomes) !== JSON.stringify(step.outcomes))
      kinds.push("results");
    if (before.pictureDigest !== step.pictureDigest) kinds.push("picture");
    if (reordered.has(step.id)) kinds.push("order");
    return kinds.length
      ? [
          {
            id: step.id,
            title: step.title,
            kinds,
            ...(controls && { controls }),
          },
        ]
      : [];
  });
  for (const step of previous) {
    if (!afterById.has(step.id))
      changes.push({ id: step.id, title: step.title, kinds: ["removed"] });
  }
  return changes;
}

const html = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char]!,
  );

function renderGuide(
  manual: ManualManifest,
  proof: ManualReceipt,
  pictures: Map<string, Buffer>,
  en: boolean,
) {
  const t = (zh: string, english: string) => (en ? english : zh);
  const toc = proof.steps
    .map(
      (step) => `<li><a href="#step-${step.id}">${html(step.title)}</a></li>`,
    )
    .join("\n");
  const body = proof.steps
    .map(
      (step, index) => `
    <section id="step-${step.id}" aria-labelledby="heading-${step.id}">
      <h2 id="heading-${step.id}">${index + 1}. ${html(step.title)}</h2>
      <p class="instruction">${html(step.instruction)}</p>
      <figure><img alt="${html(step.picture)}" src="data:image/png;base64,${pictures.get(step.id)!.toString("base64")}">
        <figcaption>${html(step.picture)}</figcaption></figure>
      <p class="result"><strong>${t("看到的结果", "What you should see")}</strong> ${step.outcomes.map(html).join(" · ")}</p>
    </section>`,
    )
    .join("\n");
  const pending = proof.unverified.length
    ? `<aside aria-labelledby="unverified"><h2 id="unverified">${t("待核对的操作", "Still to verify")}</h2>
    <dl>${proof.unverified.map((item) => `<dt>${html(item.title)}</dt><dd>${html(item.reason)}</dd>`).join("")}</dl></aside>`
    : "";
  return `<!doctype html>
<html lang="${en ? "en" : "zh-CN"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<title>${html(manual.title)}</title>
<style>
  :root { color-scheme: light; color: #1e2d27; background: #f2f5f2; font: 16px/1.7 system-ui,sans-serif; }
  body { max-width: 44rem; margin: 0 auto; padding: clamp(1rem,4vw,2.5rem); overflow-wrap: anywhere; }
  header { border-bottom: 1px solid #cfddd4; padding-bottom: 1.15rem; }
  h1,h2,p,figure { margin: 0; }
  h1 { font-size: clamp(1.8rem,5vw,2.75rem); letter-spacing: -.035em; line-height: 1.2; margin: .4rem 0 .85rem; }
  h2 { font-size: 1.15rem; line-height: 1.35; }
  header p+p { margin-top: .45rem; }
  .version { color: #216650; font-weight: 650; font-size: .875rem; }
  .audience, figcaption { color: #40594f; }
  nav,aside { padding: 1rem 1.25rem; margin: 1.35rem 0; border-radius: .75rem; background: #e4eee8; }
  nav ol { margin: .35rem 0 0; padding-left: 1.35rem; }
  a { color: #135842; text-underline-offset: .2em; }
  section { padding: 1.1rem 1.25rem; background: #fff; border: 1px solid #dbe6df; border-radius: .85rem; margin: 0 0 1rem; scroll-margin: 1rem; }
  section:target { border-color: #619381; }
  .instruction { margin: .65rem 0 .9rem; white-space: pre-line; }
  img { display: block; max-width: 100%; height: auto; border: 1px solid #dfebe5; border-radius: .5rem; }
  figcaption { font-size: .84rem; margin: .35rem 0 .8rem; }
  .result { color: #265341; padding: .65rem .85rem; background: #eef5ef; border-radius: .45rem; }
  .result strong { margin-inline-end: .35em; }
  dl { margin-bottom: 0; }
  dt { font-weight: 650; }
  dd { margin: 0 0 .65rem; }
  @media print { body { max-width:none; padding:0; } section { break-inside:avoid; } }
</style>
</head>
<body>
  <header>
    ${proof.version ? `<p class="version" data-product-version>${t(proof.versionObserved ? "实测版本" : "标注版本", proof.versionObserved ? "Tested version" : "Declared version")} ${html(proof.version)}</p>` : ""}
    <h1>${html(manual.title)}</h1>
    <p class="audience">${html(manual.audience)}</p>
    ${manual.introduction ? `<p>${html(manual.introduction)}</p>` : ""}
    ${proof.web ? `<p class="audience"><a href="${html(proof.entry)}" target="_blank" rel="noopener noreferrer">${t("实测网页", "Tested page")}</a> · <time datetime="${proof.web.checkedAt.slice(0, 10)}">${proof.web.checkedAt.slice(0, 10)}</time></p>` : ""}
  </header>
  <nav aria-label="${t("手册目录", "Guide contents")}"><h2>${t("操作步骤", "Steps")}</h2><ol>${toc}</ol></nav>
  <main>${body}${pending}</main>
</body>
</html>`;
}

export async function verifyManual(input: {
  cwd: string;
  manifest: string;
  revision: boolean;
  previous?: ManualReceipt;
  test: BrowserService["testPrototype"];
  testPublic?: BrowserService["testPublicProduct"];
  allowPublic?: (url: URL) => boolean;
  active: () => boolean;
  english: boolean;
}) {
  const t = (zh: string, en: string) => (input.english ? en : zh);
  const manifest = await workflowFile(input.cwd, input.manifest, 256 * 1024);
  const manual = manualManifestSchema.parse(
    JSON.parse(manifest.data.toString("utf8")),
  );
  const online = /^https?:\/\//i.test(manual.entry);
  const publicEntry = online ? publicWalkthroughURL(manual.entry) : undefined;
  if (online && (!publicEntry || !input.testPublic))
    throw Error(
      t(
        "请提供本轮可核验的公开网页地址。",
        "Provide a public product URL that can be tested on this turn.",
      ),
    );
  if (publicEntry && !input.allowPublic?.(publicEntry))
    throw Error(
      t(
        "请使用你在这段对话里发来的产品地址。",
        "Use a product URL you supplied in this conversation.",
      ),
    );
  const project = await realpath(input.cwd);
  const requested = path.resolve(project, manual.guide);
  const parent = await realpath(path.dirname(requested));
  const destination = path.join(parent, path.basename(requested));
  const relative = path.relative(project, destination);
  if (
    !/\.html?$/i.test(relative) ||
    path.isAbsolute(relative) ||
    relative.startsWith(".." + path.sep)
  )
    throw Error(
      t(
        "请选择项目目录内新的 HTML 手册文件。",
        "Choose a new HTML guide inside the working folder.",
      ),
    );
  const guide = relative.split(path.sep).join("/");
  let baseline: ManualEdition | undefined;
  if (input.revision) {
    const previous = input.previous;
    if (
      previous &&
      (previous.version !== manual.version || (online && !manual.version))
    )
      baseline = {
        version: previous.version,
        web: previous.web,
        guide: previous.guide,
        steps: previous.steps,
      };
    else baseline = previous?.baseline;
    if (!baseline)
      throw Error(
        t(
          "请先核对上一版手册，再记录不同版本的更新。",
          "Verify the previous guide before recording an update for a new version.",
        ),
      );
    if (guide === baseline.guide)
      throw Error(
        t(
          "请为新版选择单独的手册文件。",
          "Choose a separate guide file for the new version.",
        ),
      );
  }

  const steps: PrototypeStep[] = manual.versionMarker
    ? [{ action: "expect_text", text: manual.versionMarker }]
    : [];
  const captures = new Map<number, ManualManifest["steps"][number]>();
  const ranges = manual.steps.map((step) => {
    const start = steps.length;
    steps.push(...step.actions);
    const end = steps.length;
    captures.set(step.picture.moment === "before" ? start : end - 1, step);
    return { step, start, end };
  });
  const pictures = new Map<string, Buffer>();
  let pictureBytes = 0;
  let captureFailure: string | undefined;
  const current: Parameters<BrowserService["testPrototype"]>[0] = {
    cwd: input.cwd,
    entry: manual.entry,
    helpers: manual.assets,
    cases: [{ title: manual.title, steps }],
    active: input.active,
    english: input.english,
    observe: async ({ page, locate, stepIndex, moment, signal, settle }) => {
      const step = captures.get(stepIndex);
      if (!step || step.picture.moment !== moment) return;
      try {
        await settle?.();
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const region = locate(page, step.picture.target);
        const rect = await region.boundingBox({
          timeout: online ? 6500 : 2500,
          signal,
        });
        if (
          !rect ||
          rect.width < 20 ||
          rect.height < 16 ||
          rect.width > 1280 ||
          rect.height > 1000
        )
          throw Error(
            t(
              "请截取清楚可见的局部区域。",
              "Choose a focused, visible region for the picture.",
            ),
          );
        const picture = await region.screenshot({
          animations: "disabled",
          caret: "hide",
          timeout: online ? 6500 : 3500,
          signal,
        });
        pictureBytes += picture.length;
        if (pictureBytes > pictureBudget)
          throw Error(
            t("配图总大小超过 8 MB。", "The pictures exceed 8 MB combined."),
          );
        pictures.set(step.id, picture);
      } catch (error) {
        captureFailure =
          t(
            "无法截取此步骤的配图",
            "Could not capture the picture for this step",
          ) +
          " · " +
          step.title;
        throw error;
      }
    },
  };
  const verified = publicEntry
    ? await input.testPublic!({
        url: publicEntry.href,
        cases: current.cases,
        active: current.active,
        english: current.english,
        observe: current.observe,
        locale: manual.uiLocale,
      })
    : await input.test(current);
  const result = verified.cases[0];
  if ("changed" in verified && verified.changed)
    throw Error(
      t(
        "核验期间页面文件有变化，请重新走查。",
        "A page file changed during the walkthrough. Run it again.",
      ),
    );
  if (result.reason) throw Error(result.reason);
  if (captureFailure) throw Error(captureFailure);
  if (
    result.result !== "passed" ||
    !verified.browser ||
    pictures.size !== manual.steps.length
  ) {
    const failedIndex = result.steps.findIndex(
      (step) => step.result === "failed",
    );
    const owner = ranges.find(
      ({ start, end }) => failedIndex >= start && failedIndex < end,
    );
    const failed = result.steps[failedIndex];
    const evidence = failed?.target || failed?.expected;
    throw Error(
      [
        t("未通过手册走查", "The guide walkthrough did not pass"),
        owner?.step.title,
        evidence,
        failed?.observed,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  }

  const checkedSteps = ranges.map(
    ({ step, start, end }): ManualStepEvidence => ({
      id: step.id,
      title: step.title,
      instruction: step.instruction,
      controls: [
        ...new Set(
          step.actions.flatMap((action) => {
            if (
              action.action === "expect_text" ||
              action.action === "expect_value"
            )
              return [];
            return [
              action.target.name ?? action.target.label ?? action.target.text!,
            ];
          }),
        ),
      ],
      actionsDigest: digest(JSON.stringify(step.actions)),
      outcomes: result.steps
        .slice(start, end)
        .flatMap((action) =>
          action.observed === undefined
            ? []
            : [
                action.target
                  ? `${action.target} · ${action.observed}`
                  : action.observed,
              ],
        ),
      picture: step.picture.alt,
      pictureDigest: digest(pictures.get(step.id)!),
    }),
  );
  const receipt: ManualReceipt = {
    version: manual.version,
    guide,
    steps: checkedSteps,
    browser: verified.browser,
    entry:
      "files" in verified
        ? verified.files[0].path
        : (verified.address ?? publicEntry!.href),
    ...(!("files" in verified) && {
      web: { checkedAt: new Date().toISOString() },
    }),
    versionObserved: !!manual.versionMarker,
    unverified: manual.unverified,
    baseline,
    changes: baseline ? changedSteps(baseline.steps, checkedSteps) : [],
  };
  const data = Buffer.from(
    renderGuide(
      manual,
      receipt,
      pictures,
      manual.language ? manual.language === "en" : input.english,
    ),
  );
  const files = [
    manifest.evidence,
    ...("files" in verified ? verified.files : []),
  ];
  const temporary = await mkdtemp(path.join(os.tmpdir(), "selfme-manual-"));
  try {
    const staged = path.join(temporary, "guide.html");
    await writeFile(staged, data, { mode: 0o600 });
    for (const source of files) {
      const latest = await workflowFingerprint(input.cwd, source.path).catch(
        () => null,
      );
      if (latest?.evidence.digest !== source.digest)
        throw Error(
          t(
            "核验所用文件有变化，请重新走查。",
            "A source file changed. Run the walkthrough again.",
          ) +
            " · " +
            source.path,
        );
    }
    if ((await realpath(parent)) !== parent || !input.active())
      throw Error(
        t(
          "本轮已停止或工作目录发生变化。",
          "The turn stopped or the output folder changed.",
        ),
      );
    try {
      await copyFile(staged, destination, constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = await lstat(destination);
      if (
        !existing.isFile() ||
        (await workflowFingerprint(input.cwd, guide)).evidence.digest !==
          digest(data)
      )
        throw Error(
          t(
            "手册文件已存在，请选择新的文件名。",
            "The guide file already exists. Choose a different filename.",
          ),
        );
    }
    files.push({ path: guide, bytes: data.length, digest: digest(data) });
    return { files, manual: receipt };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
