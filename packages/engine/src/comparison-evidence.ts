import { comparisonCost } from "../../contracts/src/comparison-workflow.ts";
import { extname } from "node:path";
import type {
  ComparisonDocument,
  ComparisonFinding,
  ComparisonInput,
  ComparisonSource,
} from "../../contracts/src/comparison-workflow.ts";
import type {
  WorkbenchAssignment,
  WorkflowEvidence,
} from "../../contracts/src/workbench-workflow.ts";
import { isSearchResultsURL } from "./browser-policy.ts";
import { publicWebURL } from "./public-http.ts";
import { workflowFile, wordBody } from "./workflow-evidence.ts";
import type { Store } from "./store.ts";

type InputSource = ComparisonInput["sources"][number];
const normalized = (value: string) =>
  value.normalize("NFKC").replace(/\s+/gu, " ").trim();
// Curly quotation marks and spacing around a currency symbol change between HTML, accessibility trees and copied text.
const passage = (value: string) =>
  normalized(value)
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/(\p{Sc}) (?=\d)/gu, "$1")
    .replace(/(\d) (?=[A-Z]{3}\b)/g, "$1");
const rowKey = (row: { option: string; criterion: string }) =>
  JSON.stringify([row.option, row.criterion]);
const day = new Intl.DateTimeFormat("sv-SE", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export const comparisonFormat = {
  delivery:
    "Pass comparison directly inside record(state:'done') for the comparison check. No report file or attachment is needed. Give the findings in the user's language.",
  initial:
    "{question, options:[product or workflow names], criteria:[shared criteria], conclusion, reconsiderWhen, sources:[...], findings:[...]}",
  projectDecision:
    "Include projectDecision for a brief deciding whether or where to build: {recommendation,nextStep,options:[{name,kind:'competitor'|'alternative'}],basis:[source IDs],checks:[{assumption,method}]}. Assign a kind to every named option. Look for direct competitors and an existing substitute or manual workflow. If direct competitors are unconfirmed, describe the search scope and open questions instead of guessing. Use shared criteria such as intended user, workflow coverage and adoption effort. Give a candidate first release only if the research justifies one, and consider trying an existing option first. Point basis to sources from supported findings. Checks describe concrete interviews, trials or observations to test claims about demand and switching. Keep vendor claims about coverage separate from evidence of what users do or would pay for.",
  source:
    "{id,title,quote,url} for an original opened in this conversation. Copy a short continuous passage from a tool result that retains the actual page text, including context around prices. If native search or open actions only leave a query, URL or citation in the execution record, read the decisive passage once with selfme_web read and findText before submitting it. Use one source for several findings when it supports them. If a passage stays inaccessible, mark the finding unconfirmed. For private supplied material use {id,title,quote,file,location}; file is a project-relative text, Word document or located visual exhibit. For an actual interaction use {id,title,quote,itemId,location} from a successful browser/app observation; quote a returned result. Docs alone cannot establish observed behavior.",
  finding:
    "{option,criterion,kind:'documented'|'observed'|'inferred'|'unknown',detail,sources:[source IDs],price?}. One per option/criterion. Distinguish what a source says from your interpretation. A gap can have an empty source list; explain its consequences. At least one row must have evidence. Account limits and trials should remain scoped to their plan and date.",
  price:
    "Optional reproducible price for a comparable period: {currency:'USD',unitPrice:'12.50',units:7,minimum:0,increment:5,periods:12,terms:'...'}; units are chargeable users before seat blocks, minimum and increment apply to the relevant tier. This example buys 10 units. State territory, plan, guest assumptions, unit period and tax treatment. Use price only when the inputs are supported; custom quotes, usage pricing or missing tiers can be described with their limits instead. Use the calculated total in the reply.",
  revision:
    "Reuse the same assignment, include its comparison-update step in scope. Supply {change,conclusion,reconsiderWhen,sources:[new or changed evidence],findings:[only changed rows]}. Use new source IDs for new passages. Keep the option and criterion labels unless the scope changed. Include an updated projectDecision when options, decisive evidence or the proposed next step change. The previous comparison is retained. Name the affected rows even if only an amount changed.",
};

type Recorded = {
  origin: "web" | "observation";
  checkedOn: string;
  itemId: string;
  url?: string;
};
function recordedSource(
  store: Store,
  job: WorkbenchAssignment,
  source: InputSource,
  address?: string,
): Recorded | undefined {
  // Only actual outputs from this conversation and execution scope are eligible. Never search prompts or assistant prose for a quotation.
  const rows = store.db
    .prepare(
      `SELECT i.id, i.type, i.details, i.text, i.created_at FROM items i JOIN runs r ON r.id=i.run_id
    WHERE r.project_id=? AND COALESCE(json_extract(r.data,'$.executionEpoch'),0)=?
    AND (COALESCE(json_extract(r.data,'$.conversationId'),r.id)=? OR json_extract(r.data,'$.agent.rootRunId') IN
      (SELECT id FROM runs WHERE project_id=? AND COALESCE(json_extract(data,'$.conversationId'),id)=? AND COALESCE(json_extract(data,'$.executionEpoch'),0)=?))
    AND i.status='completed' AND i.type IN ('dynamicToolCall','mcpToolCall','webSearch','browserToolCall','toolCall')
    AND (? IS NULL OR i.id=?) AND (? IS NULL OR instr(i.details,?)>0)
    ORDER BY i.rowid DESC`,
    )
    .iterate(
      job.projectId,
      job.epoch,
      job.conversationId,
      job.projectId,
      job.conversationId,
      job.epoch,
      source.itemId ?? null,
      source.itemId ?? null,
      address ?? null,
      address ?? null,
    );
  const excerpt = passage(source.quote);
  for (const row of rows) {
    const raw = JSON.parse(String(row.details));
    if (raw.success === false || raw.isError || raw.result?.isError) continue;
    const checkedOn = day.format(new Date(String(row.created_at)));
    if (
      raw.source === "selfme.web" ||
      raw.source === "selfme.browser" ||
      raw.source === "selfme.computer"
    ) {
      const expected =
        raw.source === "selfme.web"
          ? "selfme-web:"
          : raw.source === "selfme.browser"
            ? "selfme-browser:"
            : "selfme-computer:";
      if (
        typeof raw.receiptId !== "string" ||
        row.id !== expected + raw.receiptId
      )
        continue;
      let page;
      try {
        page =
          JSON.parse(raw.contentItems?.[0]?.text ?? "null") ??
          raw.result?.structuredContent;
      } catch {
        continue;
      }
      if (address) {
        const canonical =
          typeof page?.url === "string" && publicWebURL(page.url)?.href;
        if (
          canonical &&
          !isSearchResultsURL(canonical) &&
          page.sourceKind === "page" &&
          (canonical === address ||
            publicWebURL(raw.arguments?.url)?.href === address) &&
          page.httpStatus >= 200 &&
          page.httpStatus < 300 &&
          passage(page.snapshot ?? "").includes(excerpt)
        )
          return {
            origin:
              raw.source === "selfme.browser" && source.itemId
                ? "observation"
                : "web",
            checkedOn,
            itemId: String(row.id),
            url: canonical,
          };
      } else if (
        raw.source !== "selfme.web" &&
        page &&
        !["search-results", "unavailable"].includes(page.sourceKind) &&
        !page.error &&
        (page.httpStatus === undefined ||
          (page.httpStatus >= 200 && page.httpStatus < 300)) &&
        passage(String(page.snapshot ?? page.text ?? "")).includes(excerpt)
      ) {
        return {
          origin: "observation",
          checkedOn,
          itemId: String(row.id),
          ...(page.url &&
            publicWebURL(page.url) && { url: publicWebURL(page.url)!.href }),
        };
      }
      continue;
    }
    const name = String(
      raw.tool ?? raw.name ?? raw.native?.title ?? "",
    ).toLowerCase();
    const openAction = ["openPage", "findInPage"].includes(raw.action?.type);
    if (
      /selfme_|^exec|shell|bash/.test(name) ||
      raw.action?.type === "search" ||
      (!openAction && /search/.test(name))
    )
      continue;
    const fetch =
      /fetch|browse|read.?url|open.?page|open.?url|navigate|snapshot/.test(
        name,
      ) || openAction;
    if (!fetch) continue;
    const output = [
      raw.result?.content,
      raw.rawOutput,
      raw.native?.rawOutput,
      raw.contentItems,
      raw.native?.content,
      row.text,
    ];
    if (
      !output.some((value) =>
        passage(
          typeof value === "string" ? value : JSON.stringify(value ?? ""),
        ).includes(excerpt),
      )
    )
      continue;
    if (address) {
      const targets = [
        raw.action?.url,
        raw.arguments?.url,
        raw.native?.rawInput?.url,
        raw.input?.url,
        raw.result?.url,
      ];
      if (
        !targets.some(
          (value) =>
            typeof value === "string" && publicWebURL(value)?.href === address,
        )
      )
        continue;
    } else if (!source.itemId || !/browser|snapshot|computer/.test(name))
      continue;
    return {
      origin:
        source.itemId && /browser|snapshot|computer/.test(name)
          ? "observation"
          : "web",
      checkedOn,
      itemId: String(row.id),
      url: address,
    };
  }
}

function quotedRate(text: string, rate: number) {
  if (rate === 0 && /\bfree\b|免费/i.test(text)) return true;
  const numbers = text.match(/\d+(?:[.,]\d+| \d{3}(?!\d))*/g) ?? [];
  return numbers.some((number) => {
    const value = number.replaceAll(" ", "");
    if (Number(value) === rate) return true;
    if (
      /^\d+(?:,\d{3})*(?:\.\d+)?$/.test(value) &&
      Number(value.replaceAll(",", "")) === rate
    )
      return true;
    return (
      /^\d+(?:\.\d{3})*(?:,\d+)?$/.test(value) &&
      Number(value.replaceAll(".", "").replace(",", ".")) === rate
    );
  });
}

export async function verifyComparison(
  store: Store,
  cwd: string,
  job: WorkbenchAssignment,
  input: ComparisonInput,
  previous: ComparisonDocument | undefined,
  updating: boolean,
  en: boolean,
) {
  const error = (zh: string, english: string) => Error(en ? english : zh);
  if (updating && (!previous || !input.change))
    throw error(
      "先核对原比较，再注明本次变化。",
      "Check the original comparison first and state what changed.",
    );
  if (!updating && input.change)
    throw error(
      "请在变更步骤调整已完成的比较。",
      "Use the revision stage to update a comparison.",
    );
  const base = updating ? previous : undefined;
  const options = input.options ?? base?.options,
    criteria = input.criteria ?? base?.criteria,
    question = input.question ?? base?.question;
  if (!options || options.length < 2 || !criteria || !question)
    throw error(
      "请说明要决定的问题，并提供至少两个候选和共同的比较项。",
      "Give the decision, at least two options and their shared criteria.",
    );
  for (const list of [options, criteria]) {
    const keys = new Set(list.map((value) => normalized(value).toLowerCase()));
    if (keys.size !== list.length)
      throw error(
        "候选和比较项各自需要可区分的名称。",
        "Give each option and each criterion a distinct name.",
      );
  }
  const active = (r: ComparisonFinding) =>
    options.includes(r.option) && criteria.includes(r.criterion);
  const rows = new Map(
    base?.findings.filter(active).map((row) => [rowKey(row), row]),
  );
  const touched = new Set<string>(),
    supplied = new Set<string>();
  const sources = new Map(base?.sources.map((s) => [s.id, s]));
  const missingPassages: string[] = [];
  const originals = new Map<string, Awaited<ReturnType<typeof workflowFile>>>();
  const readFile = async (file: string) => {
    let data = originals.get(file);
    if (!data) {
      data = await workflowFile(cwd, file);
      originals.set(file, data);
    }
    return data;
  };
  for (const src of input.sources) {
    if (supplied.has(src.id))
      throw error("同一出处重复提交。", "A source ID occurs more than once.");
    supplied.add(src.id);
    const old = sources.get(src.id);
    if (
      old &&
      (old.quote !== src.quote ||
        old.location !== src.location ||
        old.file !== src.file ||
        (src.itemId && src.itemId !== old.itemId) ||
        (src.url
          ? publicWebURL(src.url)?.href !== old.url
          : !src.itemId && !!old.url))
    )
      throw error(
        "新出处请使用新的编号，保留原对照的依据。",
        "Give a new passage its own ID to preserve earlier evidence.",
      );
    let accepted: ComparisonSource;
    if (src.file && !src.url && !src.itemId) {
      const { data, evidence } = await readFile(src.file);
      const ext = extname(evidence.path).toLowerCase();
      const text =
        ext === ".docx"
          ? await wordBody(data)
          : /\.(?:txt|md|csv|tsv|json|html?|xml|log)$/i.test(ext)
            ? data.toString("utf8")
            : undefined;
      if (text !== undefined && !passage(text).includes(passage(src.quote)))
        throw error(
          "在所引材料中找不到这段原文。",
          "The quoted passage is missing from the supplied material.",
        );
      if (
        text === undefined &&
        (!/\.(?:pdf|png|jpe?g|webp)$/i.test(ext) || !src.location)
      )
        throw error(
          "视觉材料需要可回查的页码或截图位置。",
          "Identify the page or screenshot location of a visual exhibit.",
        );
      accepted = {
        ...src,
        file: evidence.path,
        checkedOn: day.format(new Date()),
        origin: "material",
        evidence,
        ...(text === undefined && { visualLocation: true }),
      };
    } else {
      const address = src.url && publicWebURL(src.url)?.href;
      if (
        src.file ||
        (src.url && (!address || isSearchResultsURL(address))) ||
        (!address && !src.itemId)
      )
        throw error(
          "请引用原文页面、工作目录中的材料，或实际操作记录。",
          "Cite an original page, a supplied project file or a recorded interaction.",
        );
      const match = recordedSource(store, job, src, address || undefined);
      if (!match) {
        missingPassages.push(src.id + " · " + src.title);
        continue;
      }
      accepted = { ...src, ...match };
    }
    sources.set(src.id, accepted);
  }
  if (missingPassages.length) {
    const missing = missingPassages.join("\n");
    throw error(
      "未在本对话的成功操作中找到以下原文。仅需核对列出的摘录，其他出处可以沿用。仍查不到的标为待确认。\n" +
        missing,
      "These passages are missing from successful reads in this conversation. Recheck only the listed sources, or mark their findings unconfirmed. Keep the other sources.\n" +
        missing,
    );
  }
  for (const row of input.findings) {
    const key = rowKey(row);
    if (touched.has(key) || !active(row))
      throw error(
        "比较项重复或不在当前候选范围内。",
        "A finding is duplicated or outside the selected options and criteria.",
      );
    touched.add(key);
    const refs = row.sources.map((id) => sources.get(id));
    if (
      refs.some((s) => !s) ||
      new Set(row.sources).size !== row.sources.length ||
      (!refs.length && row.kind !== "unknown")
    )
      throw error(
        "已查明的差异需要逐项给出可回查的出处。",
        "Each supported finding needs its own traceable evidence.",
      );
    if (
      row.kind === "observed" &&
      !refs.some((s) => s?.origin === "observation")
    )
      throw error(
        "实际观察需要操作记录；仅有产品说明时请标为资料说明。",
        "An observation requires an interaction record. Label published behavior as documented.",
      );
    if (row.price && row.kind === "unknown")
      throw error(
        "计费条件待确认时，请说明缺口，暂缓给出确定金额。",
        "Leave the amount open until its billing terms are supported.",
      );
    if (row.price) {
      const rate = Number(row.price.unitPrice);
      const quoted = refs.map((s) => normalized(s!.quote)).join("\n");
      if (!quotedRate(quoted, rate))
        throw error(
          row.option +
            " · " +
            row.criterion +
            " 的所引原文没有这项单价，请引用含单价的段落或将价格留待确认。",
          "The cited passage for " +
            row.option +
            " · " +
            row.criterion +
            " does not contain this unit price. Cite the rate or leave the price open.",
        );
    }
    rows.set(key, { ...row, ...(row.price && comparisonCost(row.price, en)) });
  }
  const findings: ComparisonFinding[] = [];
  for (const criterion of criteria)
    for (const option of options) {
      const row = rows.get(rowKey({ criterion, option }));
      if (!row)
        throw error(
          `请补充「${option} · ${criterion}」的结果或待确认事项。`,
          `Cover "${option} · ${criterion}" or mark it unconfirmed.`,
        );
      findings.push(row);
    }
  if (findings.every((r) => r.kind === "unknown"))
    throw error(
      "尚无可以支撑比较的发现，请将步骤保留为待补材料。",
      "No supported findings yet. Keep the stage open for evidence.",
    );
  const decision = input.projectDecision ?? base?.projectDecision;
  if (decision) {
    const named = new Set(decision.options.map((option) => option.name));
    if (
      decision.options.length !== options.length ||
      options.some((option) => !named.has(option))
    )
      throw error(
        "请在立项判断中为每个比较对象标明是直接竞品还是替代方案。",
        "Classify each compared option as a direct competitor or alternative in the launch decision.",
      );
    const supported = new Set(
      findings
        .filter((row) => row.kind !== "unknown")
        .flatMap((row) => row.sources),
    );
    if (
      new Set(decision.basis).size !== decision.basis.length ||
      decision.basis.some((id) => !supported.has(id))
    )
      throw error(
        "立项依据需要引用对照中已核对的出处。",
        "The launch decision needs distinct sources from supported findings.",
      );
  }
  const used = new Set(findings.flatMap((r) => r.sources));
  const acceptedSources = [...sources.values()].filter((s) => used.has(s.id));
  const files = new Map<string, WorkflowEvidence>();
  for (const s of acceptedSources)
    if (s.evidence) {
      const actual = (await readFile(s.evidence.path)).evidence;
      if (actual.digest !== s.evidence.digest)
        throw error(
          "所引材料已更新，请重新核对受影响的出处。",
          "A cited file changed. Recheck the affected passage.",
        );
      files.set(actual.path, actual);
    }
  const comparison: ComparisonDocument = {
    question,
    options,
    criteria,
    findings,
    sources: acceptedSources,
    conclusion: input.conclusion,
    reconsiderWhen: input.reconsiderWhen,
    ...(input.change && { change: input.change }),
    ...(decision && { projectDecision: decision }),
  };
  return {
    comparison,
    files: [...files.values()],
    verified: en
      ? "Comparison coverage and source records checked"
      : "已核对比较项与出处记录",
    outstanding: findings
      .filter((r) => r.kind === "unknown")
      .map((r) => r.option + " · " + r.criterion + " · " + r.detail),
  };
}
