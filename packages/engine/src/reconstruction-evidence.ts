import path from "node:path";
import { lstat, realpath, stat } from "node:fs/promises";
import { z } from "zod";
import {
  workflowFile,
  workflowFingerprint,
  workflowPath,
} from "./workflow-evidence.ts";
import type { WorkflowEvidence } from "../../contracts/src/workbench-workflow.ts";

const text = z.string().trim().min(1).max(2048);
const digest = z.string().regex(/^[0-9a-f]{64}$/i);
export const releaseReceipt = z.object({
  evidence_id: text,
  subject: z.object({ digest: z.object({ sha256: digest }) }),
  operation: text,
  provider: z.object({ name: text, version: z.string().optional() }),
  normalized_result: z.unknown(),
  parameters: z.record(z.string(), z.unknown()).optional(),
  confidence: z.string().optional(),
  authority: z.string().optional(),
  limitations: z.array(z.string()).optional(),
  selfme: z.object({ route: z.literal("local-cli"), version: text }).optional(),
});
type Receipt = z.infer<typeof releaseReceipt>;

export function functionEvidence(result: Receipt) {
  const procedure = result.parameters?.procedure;
  const code = result.normalized_result;
  if (
    result.operation !== "procedure_pseudo_code" ||
    typeof procedure !== "string" ||
    !procedure.trim() ||
    typeof code !== "string" ||
    !code.trim() ||
    result.confidence !== "observed" ||
    result.authority !== "shipped-artifact"
  )
    return;
  return { procedure, code };
}
export function sameProcedure(left: string, right: string) {
  if (left === right) return true;
  const address = /^0x[0-9a-f]{1,32}$/i;
  return (
    address.test(left) && address.test(right) && BigInt(left) === BigInt(right)
  );
}
const comparison = z.object({
  original: text,
  rebuilt: text,
  cases: z
    .array(
      z.object({
        name: text,
        input: text,
        before: text,
        after: text,
        change: z.object({ reason: text, expected: text }).optional(),
      }),
    )
    .min(1)
    .max(48),
  unverified: z.array(text).max(48).optional(),
});

export async function prepareReleaseInspection(
  cwd: string,
  capabilityRoot: string | undefined,
  artifact: string,
  report: string,
  en: boolean,
) {
  const root = await realpath(cwd);
  const original = await workflowPath(root, artifact);
  if (!(await stat(original.resolved)).isFile())
    throw Error(en ? "Choose a release file." : "请选择发布文件。");
  const destination = path.resolve(root, report);
  const directory = await realpath(path.dirname(destination));
  const relative = path.relative(
    root,
    path.join(directory, path.basename(destination)),
  );
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(".." + path.sep) ||
    path.isAbsolute(relative) ||
    path.extname(relative).toLowerCase() !== ".json"
  )
    throw Error(
      en
        ? "Choose a new JSON report inside the project."
        : "请在项目内选择新的 JSON 结果文件。",
    );
  const exists = await lstat(destination).then(
    () => true,
    (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
  if (exists)
    throw Error(
      en
        ? "This report path is in use. Verify the existing report or choose a new name."
        : "结果文件已存在。可直接核对这份结果，或另选文件名。",
    );
  const runner = await realpath(
    path.join(
      capabilityRoot ?? path.resolve("resources/capabilities"),
      "plugins/software-engineering/scripts/inspect-release.mjs",
    ),
  );
  const reportName = relative.split(path.sep).join("/");
  return {
    tool: "REA",
    artifact: original.relative,
    report: reportName,
    localTool: {
      name: "selfme_release_analysis",
      arguments: {
        action: "inspect",
        artifact: original.relative,
        report: reportName,
      },
    },
    argv: [
      "node",
      runner,
      original.resolved,
      path.join(root, relative),
      ...(en ? ["--en"] : []),
    ],
    instruction: en
      ? "Use an available native REA or call localTool. The local tool can offer installation here. Save the original evidence and release together with a finding you can verify."
      : "优先使用当前工具已接入的 REA，也可以调用 localTool，在对话中按需安装。提交原始结果和发布文件，附上要核对的发现。",
  };
}

// Native MCP and the local CLI both return upstream REA Evidence. The digest ties either route to the same release.
async function inspectReceipt(
  cwd: string,
  receiptFile: string,
  releaseFile: string,
  en: boolean,
) {
  const report = await workflowFile(cwd, receiptFile);
  let json: unknown;
  try {
    json = JSON.parse(report.data.toString("utf8"));
  } catch {
    /* handled below */
  }
  const parsed = releaseReceipt.safeParse(json);
  if (!parsed.success)
    throw Error(
      en
        ? "The result is missing REA evidence or its release fingerprint."
        : "结果缺少 REA 原始证据或构建指纹。",
    );
  const result = parsed.data;
  const original = (await workflowFingerprint(cwd, releaseFile)).evidence;
  if (original.digest !== result.subject.digest.sha256.toLowerCase())
    throw Error(
      en
        ? "This REA result belongs to a different build."
        : "这份 REA 结果对应另一个构建。",
    );
  const fn = functionEvidence(result);
  const observed = result.normalized_result;
  const observations = fn
    ? [fn.code]
    : result.operation === "inspect_artifact" &&
        observed &&
        typeof observed === "object" &&
        "observations" in observed
      ? observed.observations
      : undefined;
  if (!Array.isArray(observations) || !observations.length)
    throw Error(
      en
        ? "The REA report contains no observations to verify."
        : "这份 REA 结果没有可以核对的观察记录。",
    );
  return { report: report.evidence, original, result, observations, fn };
}

function citesObservation(observations: unknown[], quote: string) {
  const remaining = [...observations];
  while (remaining.length) {
    const value = remaining.pop();
    if (typeof value === "string" && value.includes(quote)) return true;
    if (typeof value === "number" && String(value) === quote) return true;
    if (value && typeof value === "object")
      for (const part of Object.values(value)) remaining.push(part);
  }
  return false;
}

export async function verifyReleaseInspection(
  cwd: string,
  files: string[],
  quote: string | undefined,
  en: boolean,
  procedure?: string,
  requireFunction = false,
) {
  if (!files.length || files.length % 2 || !quote)
    throw Error(
      en
        ? "Supply the REA JSON and original release in pairs, plus a finding to verify."
        : "请成对提供 REA 结果和发布原件，并引用一项要核对的发现。",
    );
  const builds = [];
  for (let index = 0; index < files.length; index += 2)
    builds.push(await inspectReceipt(cwd, files[index], files[index + 1], en));
  const cited = builds.filter((b) => citesObservation(b.observations, quote));
  if (!cited.length)
    throw Error(
      en
        ? "The cited finding is absent from the REA observations."
        : "在 REA 的观察结果中找不到所引用的内容。",
    );
  if (
    (requireFunction || procedure) &&
    !cited.some(
      (b) => b.fn && (!procedure || sameProcedure(b.fn.procedure, procedure)),
    )
  )
    throw Error(
      en
        ? "Supply pseudocode from the specified function and cite a passage from it."
        : "请提供所指函数的反编译结果，并引用其中一段伪代码。",
    );
  const sources = builds.flatMap((b) => {
    if (!b.fn) return [];
    const code = b.fn.code.trim(),
      index = Math.max(0, code.indexOf(quote));
    const start = Math.max(
      0,
      index - 600,
      code.lastIndexOf("\n", Math.max(0, index - 300)) + 1,
    );
    return [
      {
        file: b.original.path,
        report: b.report.path,
        procedure: b.fn.procedure,
        provider: b.result.provider.name,
        excerpt: code.slice(start, start + 1800),
        partial: start > 0 || code.length > start + 1800,
      },
    ];
  });
  const versions = [
    ...new Set(builds.map((b) => b.result.selfme?.version).filter(Boolean)),
  ].join(", ");
  const tool = versions ? "REA " + versions : "REA";
  const restrictions = builds.some((b) => b.result.limitations?.length);
  return {
    files: builds.flatMap((b) => [b.report, b.original]),
    releaseDigests: [...new Set(builds.map((b) => b.original.digest))],
    ...(sources.length ? { functions: sources } : {}),
    verified: en
      ? `${tool} evidence matched to ${builds.length} original release(s)`
      : `${tool} 分析结果已与 ${builds.length} 份原件核对`,
    outstanding: restrictions
      ? [
          en
            ? "See each original report for its coverage and limits. Runtime behavior requires separate observation."
            : "各版的分析范围和限制见对应的原始结果。软件运行时的表现另行核对。",
        ]
      : [],
  };
}

export async function verifyBehaviorMatch(
  cwd: string,
  files: string[],
  en: boolean,
  inspectedDigests: string[] = [],
) {
  if (files.length !== 1)
    throw Error(
      en
        ? "Supply one behavior comparison JSON file."
        : "请提供一份新旧行为对照 JSON。",
    );
  const report = await workflowFile(cwd, files[0]);
  let json: unknown;
  try {
    json = JSON.parse(report.data.toString("utf8"));
  } catch {
    /* handled below */
  }
  const parsed = comparison.safeParse(json);
  if (!parsed.success)
    throw Error(
      en
        ? "The comparison needs both builds, inputs and separate outputs for every case."
        : "对照表需包含两份程序、每项输入和分别取得的输出。",
    );
  const plan = parsed.data;
  const evidence = new Map<string, WorkflowEvidence>([
    [report.evidence.path, report.evidence],
  ]);
  const cache = new Map<
    string,
    Awaited<ReturnType<typeof workflowFingerprint>>
  >();
  const read = async (file: string) => {
    const item = cache.get(file) ?? (await workflowFingerprint(cwd, file));
    cache.set(file, item);
    evidence.set(item.evidence.path, item.evidence);
    return item;
  };
  const original = await read(plan.original),
    rebuilt = await read(plan.rebuilt);
  if (
    inspectedDigests.length &&
    !inspectedDigests.includes(original.evidence.digest)
  )
    throw Error(
      en
        ? "The original in this comparison does not match a previously inspected release."
        : "对照表里的原版与已经查验的发布文件不一致。",
    );
  const names = new Set<string>();
  if (
    !original.evidence.bytes ||
    !rebuilt.evidence.bytes ||
    original.identity === rebuilt.identity ||
    original.evidence.path === report.evidence.path ||
    rebuilt.evidence.path === report.evidence.path
  )
    throw Error(
      en
        ? "Supply separate original and rebuilt programs."
        : "请分别提供旧程序和新实现。",
    );
  for (const entry of plan.cases) {
    if (names.has(entry.name))
      throw Error(
        en ? "Give every case a distinct name." : "请给每个场景不同的名称。",
      );
    names.add(entry.name);
    const input = await read(entry.input),
      before = await read(entry.before),
      after = await read(entry.after);
    const excluded = new Set([
      input.identity,
      original.identity,
      rebuilt.identity,
    ]);
    if (
      before.identity === after.identity ||
      excluded.has(before.identity) ||
      excluded.has(after.identity) ||
      [before, after].some(
        (item) => item.evidence.path === report.evidence.path,
      )
    )
      throw Error(
        (en
          ? "Record the two outputs separately: "
          : "请分别记录两版的实际输出 · ") + entry.name,
      );
    const expected = entry.change ? await read(entry.change.expected) : before;
    if (
      entry.change &&
      (expected.identity === after.identity ||
        expected.identity === before.identity ||
        excluded.has(expected.identity) ||
        expected.evidence.path === report.evidence.path)
    )
      throw Error(
        (en
          ? "Supply an independent expected result: "
          : "请另外提供约定的预期结果 · ") + entry.name,
      );
    if (expected.evidence.digest !== after.evidence.digest)
      throw Error(
        (en
          ? "Output differs from the expected result: "
          : "输出与预期不一致 · ") + entry.name,
      );
  }
  const changes = plan.cases.filter((item) => item.change).length;
  return {
    files: [...evidence.values()],
    outstanding: plan.unverified ?? [],
    verified: en
      ? `Compared ${names.size} captured outcomes · ${changes} intentional changes`
      : `已核对 ${names.size} 组新旧输出 · ${changes} 项有意变化`,
  };
}
