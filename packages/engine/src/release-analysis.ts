import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  link,
  lstat,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { z } from "zod";
import {
  functionEvidence,
  releaseReceipt,
  sameProcedure,
} from "./reconstruction-evidence.ts";
import {
  ReleaseTools,
  supportedReleaseEngine,
  type ReleaseComponent,
} from "./release-tools.ts";
import {
  workflowFile,
  workflowFingerprint,
  workflowPath,
} from "./workflow-evidence.ts";

const exec = promisify(execFile);
const actions = [
  "inspect",
  "functions",
  "strings",
  "references",
  "decompile",
] as const;
const line = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^\x00-\x1f]+$/);
const analysisCall = z
  .object({
    action: z.enum(actions),
    artifact: z.string().min(1).max(2048),
    select: line.optional(),
    report: z.string().min(1).max(2048).optional(),
    offset: z.number().int().min(0).max(24000000).default(0),
  })
  .strict();
export const RELEASE_ANALYSIS_TOOL = {
  type: "function",
  name: "selfme_release_analysis",
  description:
    "Analyze a local software release or answer a question about compiled behavior. Prefer a live native REA when available. Otherwise inspect a package, find functions/strings by literal fragment, follow references, or decompile a named function/address. SelfMe handles missing local tools with the user's consent. Cite the actual pseudocode and report in the answer. Do not launch the inspected program.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action", "artifact"],
    properties: {
      action: { type: "string", enum: actions },
      artifact: {
        type: "string",
        description: "Original file in the current project.",
      },
      select: {
        type: "string",
        description:
          "Literal fragment for functions/strings, or an observed name/address for references/decompile. Omit for inspect.",
      },
      report: {
        type: "string",
        description:
          "Optional project-relative JSON report. Decompilation automatically retains a report when writing is allowed.",
      },
      offset: {
        type: "integer",
        description:
          "Continue from nextOffset. Pass the saved report to read the same pseudocode without running the analysis again.",
      },
    },
  },
};
export interface ReleaseAnalysisContext {
  cwd: string;
  capabilities: string;
  tools: Pick<ReleaseTools, "environment" | "install" | "needsJdk">;
  en: boolean;
  writable: boolean;
  signal: AbortSignal;
  current?: () => boolean;
  confirm: (component: ReleaseComponent, needsJdk: boolean) => Promise<boolean>;
  installing?: (component: ReleaseComponent, progress?: number) => void;
}

// Publish a complete new report. A retry may reuse only the identical upstream evidence.
async function saveReport(
  root: string,
  name: string,
  data: Record<string, unknown>,
  check: () => void,
) {
  const target = path.resolve(root, name);
  const parent = await realpath(path.dirname(target));
  const file = path.join(parent, path.basename(target)),
    relative = path.relative(root, file);
  if (
    !relative ||
    relative.split(path.sep)[0] === ".." ||
    path.isAbsolute(relative) ||
    path.extname(file).toLowerCase() !== ".json"
  )
    throw Error("请在项目内选择 JSON 结果文件。");
  const stage = await mkdtemp(path.join(parent, ".selfme-rea-"));
  try {
    const prepared = path.join(stage, "evidence");
    const readable = JSON.stringify(data, null, 2) + "\n";
    const serialized =
      Buffer.byteLength(readable) <= 24 * 1024 * 1024
        ? readable
        : JSON.stringify(data);
    await writeFile(prepared, serialized, {
      mode: 0o600,
    });
    if ((await realpath(parent)) !== parent)
      throw Error("结果目录已改变，请重试。");
    check();
    try {
      await link(prepared, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const info = await lstat(file);
      if (!info.isFile() || info.size > 24 * 1024 * 1024)
        throw Error("结果文件名已被占用。");
      const old = await readFile(file, "utf8")
        .then((text) => JSON.parse(text))
        .catch(() => null);
      if (
        old?.evidence_id !== data.evidence_id ||
        JSON.stringify(old.normalized_result) !==
          JSON.stringify(data.normalized_result) ||
        JSON.stringify(old.subject?.digest) !==
          JSON.stringify((data.subject as { digest: unknown }).digest) ||
        old.operation !== data.operation ||
        JSON.stringify(old.parameters) !== JSON.stringify(data.parameters)
      )
        throw Error("结果文件名已被占用。");
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  return relative.split(path.sep).join("/");
}

export async function analyzeRelease(
  ctx: ReleaseAnalysisContext,
  args: unknown,
) {
  const call = analysisCall.parse(args),
    en = ctx.en;
  if ((call.action === "inspect") === !!call.select)
    throw Error(
      en
        ? "Supply a selection only for a function or search operation."
        : "查找或反编译需要名称或地址，检查发布包无需选择函数。",
    );
  const readSaved =
    call.action === "decompile" && call.offset > 0 && !!call.report;
  if (call.report && !readSaved && !ctx.writable)
    throw Error(
      en
        ? "The current role can read findings but cannot save project files."
        : "当前角色可读取分析结果，但没有写入项目文件的权限。",
    );
  const root = await realpath(ctx.cwd);
  const source = await workflowPath(root, call.artifact);
  if (!(await stat(source.resolved)).isFile())
    throw Error(
      en ? "Choose an original release file." : "请选择发布原件中的普通文件。",
    );
  const check = () => {
    ctx.signal.throwIfAborted();
    if (ctx.current && !ctx.current())
      throw Error(
        en ? "This analysis is no longer active." : "本轮分析已结束。",
      );
  };
  const runner = path.join(
    ctx.capabilities,
    "plugins/software-engineering/scripts/inspect-release.mjs",
  );
  const argv = [
    runner,
    source.resolved,
    "-",
    "--action",
    call.action,
    ...(call.select ? ["--select", call.select] : []),
    ...(en ? ["--en"] : []),
  ];
  const tried = new Set<ReleaseComponent>();
  let raw: Record<string, unknown> | undefined;
  if (readSaved) {
    const existing = await workflowFile(root, call.report!);
    const parsed: unknown = JSON.parse(existing.data.toString("utf8"));
    if (!releaseReceipt.safeParse(parsed).success)
      throw Error(
        en ? "The saved REA report is incomplete." : "保存的 REA 报告不完整。",
      );
    raw = parsed as Record<string, unknown>;
  }
  while (!raw) {
    check();
    try {
      const { stdout } = await exec(process.execPath, argv, {
        cwd: tmpdir(),
        env: await ctx.tools.environment(),
        signal: ctx.signal,
        timeout: 260000,
        maxBuffer: 24 * 1024 * 1024,
        windowsHide: true,
      });
      raw = JSON.parse(stdout);
      if (!raw || typeof raw !== "object") throw Error("Empty REA result");
    } catch (error) {
      check();
      const failure = error as { code?: number; stderr?: string };
      const component =
        failure.code === 78
          ? "rea"
          : failure.code === 69
            ? "engine"
            : undefined;
      if (!component || tried.has(component))
        throw Error(
          failure.stderr?.trim().slice(-650) ||
            (en ? "REA could not return evidence." : "REA 未能返回分析结果。"),
        );
      if (component === "engine" && !supportedReleaseEngine())
        throw Error(
          en
            ? "A compatible native engine is required on this platform. Package inspection is still available."
            : "此系统架构需要已有的兼容反编译引擎。仍可检查发布包。",
        );
      if (!ctx.writable)
        throw Error(
          en
            ? "The analysis tool is missing. A writable task can install it with your approval."
            : "缺少本机分析工具。可在允许修改的任务里确认安装。",
        );
      tried.add(component);
      if (
        !(await ctx.confirm(
          component,
          component === "engine" && (await ctx.tools.needsJdk()),
        ))
      )
        throw Error(
          en
            ? "Installation was declined. This analysis was not performed."
            : "已跳过安装，本次分析未执行。",
        );
      check();
      ctx.installing?.(component);
      try {
        await ctx.tools.install(component, ctx.signal, (percent) => {
          if (!ctx.signal.aborted) ctx.installing?.(component, percent);
        });
      } catch (error) {
        check();
        const reason = error instanceof Error ? error.message : "";
        if (/校验|checksum|integrity/i.test(reason))
          throw Error(
            en
              ? "The official download failed its integrity check. Retry the installation."
              : "官方安装包未通过完整性校验，请重新安装。",
          );
        if (/ENOSPC|disk full|no space/i.test(reason))
          throw Error(
            en
              ? "There is not enough free disk space for the analysis tool."
              : "磁盘空间不足，无法安装分析工具。",
          );
        throw Error(
          en
            ? "The analysis tool could not be installed. Check network access to the official package source and try again."
            : "分析工具安装未完成。请确认能访问官方安装包，再试一次。",
        );
      }
    }
  }
  const result = releaseReceipt.parse(raw);
  const original = (await workflowFingerprint(root, source.relative)).evidence;
  if (original.digest !== result.subject.digest.sha256.toLowerCase())
    throw Error(
      en
        ? "The file changed during analysis. Run it again."
        : "分析期间原文件已改变，请重新分析。",
    );
  const fn = functionEvidence(result);
  if (
    call.action === "decompile" &&
    (!fn || !call.select || !sameProcedure(fn.procedure, call.select))
  )
    throw Error(
      en
        ? "REA did not return pseudocode for the requested function."
        : "REA 没有返回所选函数的伪代码。",
    );
  const operations: Record<(typeof actions)[number], string> = {
    inspect: "inspect_artifact",
    functions: "search_procedures",
    strings: "search_strings",
    references: "xrefs",
    decompile: "procedure_pseudo_code",
  };
  if (operations[call.action] !== result.operation)
    throw Error(
      en
        ? "REA returned a different operation."
        : "REA 返回的操作与当前请求不符。",
    );
  const defaultReport =
    fn && ctx.writable
      ? "REA-" +
        original.digest.slice(0, 12) +
        "-" +
        createHash("sha256")
          .update(result.evidence_id)
          .digest("hex")
          .slice(0, 12) +
        ".json"
      : undefined;
  const name = call.report ?? defaultReport;
  const report = readSaved
    ? (await workflowPath(root, call.report!)).relative
    : name
      ? await saveReport(root, name, raw, check)
      : undefined;
  const content = fn?.code ?? result.normalized_result;
  const value = typeof content === "string" ? content : JSON.stringify(content);
  const end = call.offset + 12000;
  check();
  return {
    artifact: original.path,
    sha256: original.digest,
    evidenceId: result.evidence_id,
    operation: result.operation,
    provider: result.provider.name,
    ...(report && { report }),
    ...(fn && { procedure: fn.procedure }),
    excerpt: value.slice(call.offset, end),
    ...(value.length > end && { nextOffset: end }),
    limitations: result.limitations ?? [],
  };
}
