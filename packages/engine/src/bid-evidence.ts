import path from "node:path";
import { z } from "zod";
import {
  bidTotalAmounts,
  cells,
  decimal,
  verifyWorkflowEvidence,
  wordBody,
  workflowFile,
} from "./workflow-evidence.ts";
import type { WorkflowEvidence } from "../../contracts/src/workbench-workflow.ts";

const text = z.string().trim().min(1).max(2400);
const ref = z.object({ file: text, at: text, quote: text }).strict();
const row = z
  .object({
    id: text,
    kind: z.enum(["price", "mandatory", "scored", "format"]),
    requirement: text,
    source: ref,
    quantity: z.string().trim().min(1).optional(),
    unit: text.optional(),
  })
  .strict();
const scopeSchema = z
  .object({
    lot: text,
    pricing: z.enum(["items", "review"]),
    requirements: z.array(row).min(1).max(3000),
    anonymous: z
      .object({ requirementId: text, identifiers: z.array(ref).min(1).max(30) })
      .strict()
      .optional(),
  })
  .strict();
const responseSchema = z
  .object({
    responses: z
      .array(
        z
          .object({
            id: text,
            status: z.enum(["addressed", "pending", "deviation"]),
            response: ref.optional(),
            evidence: z.array(ref).max(12).optional(),
            note: text.optional(),
          })
          .strict(),
      )
      .max(3000),
    anonymousVolumes: z.array(text).max(30).optional(),
  })
  .strict();
type Finding = {
  files: WorkflowEvidence[];
  verified: string;
  bidBasis?: string;
  quoteTotal?: string;
  outstanding?: string[];
};
type Check = "tender" | "covered-quote" | "bid-document";

/** The accepted scope is a separate artifact from the supplier's quote and response. */
export async function verifyBidEvidence(
  check: Check,
  cwd: string,
  filenames: string[],
  inherited: string | undefined,
  totals: string[],
  english: boolean,
): Promise<Finding> {
  const msg = (zh: string, en: string) => (english ? en : zh);
  const stop = (zh: string, en: string): never => {
    throw Error(msg(zh, en));
  };
  const files = new Map<string, WorkflowEvidence>();
  const cache = new Map<string, string | null>();
  const read = async (name: string) => {
    const f = await workflowFile(cwd, name);
    files.set(f.evidence.path, f.evidence);
    return f;
  };
  const json = async <T>(name: string, schema: z.ZodType<T>) => {
    const f = await read(name);
    if (f.data.length > 2_000_000)
      stop("核对索引过大。", "The review index is too large.");
    let data: unknown;
    try {
      data = JSON.parse(f.data.toString("utf8"));
    } catch {
      stop("无法读取核对索引 · " + name, "Invalid JSON index · " + name);
    }
    const val = schema.safeParse(data);
    if (!val.success)
      return stop(
        "核对索引格式不符 · " +
          name +
          " · " +
          val.error.issues[0].path.join("."),
        "Invalid review index · " +
          name +
          " · " +
          val.error.issues[0].path.join("."),
      );
    return val.data;
  };
  const notes = new Set<string>();
  const readText = async (name: string) => {
    if (cache.has(name)) return cache.get(name)!;
    const f = await read(name),
      ext = path.extname(name).toLowerCase();
    const body =
      ext === ".docx"
        ? await wordBody(f.data)
        : [".txt", ".md", ".csv", ".tsv"].includes(ext)
          ? f.data.toString("utf8")
          : null;
    cache.set(name, body);
    return body;
  };
  const clean = (s: string) => s.normalize("NFKC").replace(/\s+/gu, "");
  const locate = async (r: z.infer<typeof ref>) => {
    const body = await readText(r.file);
    if (body === null)
      notes.add(
        msg("原页待核 · ", "Review original page · ") + r.file + " · " + r.at,
      );
    else if (!clean(body).includes(clean(r.quote)))
      stop(
        "未在文件中读到引用原句 · " + r.file + " · " + r.at,
        "Cited passage missing · " + r.file + " · " + r.at,
      );
  };
  const indexNames = filenames.filter((f) => f.toLowerCase().endsWith(".json"));
  // For a partial assignment the assistant can supply the basis JSON explicitly.
  let basisName = inherited;
  if (!basisName) {
    if (indexNames.length === 1 && check !== "bid-document")
      basisName = indexNames[0];
    else {
      for (const candidate of indexNames) {
        const f = await read(candidate);
        if (f.data.length > 2_000_000) continue;
        let raw: unknown;
        try {
          raw = JSON.parse(f.data.toString("utf8"));
        } catch {
          continue;
        }
        if (scopeSchema.safeParse(raw).success) {
          if (basisName)
            stop(
              "只可选用一个标段的范围索引。",
              "Choose one lot scope per commission.",
            );
          basisName = candidate;
        }
      }
    }
  }
  if (!basisName)
    return stop(
      "请提供本标段的招标范围 JSON 索引。",
      "Supply the accepted tender scope JSON for this lot.",
    );
  const scope = await json(basisName, scopeSchema);
  const ids = new Set<string>();
  for (const r of scope.requirements) {
    if (ids.has(r.id))
      stop("招标要求编号重复 · " + r.id, "Duplicate requirement · " + r.id);
    ids.add(r.id);
    if (path.resolve(cwd, r.source.file) === path.resolve(cwd, basisName))
      stop(
        "招标依据须指向原始材料。",
        "A requirement must reference its original source.",
      );
    await locate(r.source);
  }
  if (scope.anonymous) {
    if (
      !scope.requirements.some(
        (r) => r.kind === "format" && r.id === scope.anonymous!.requirementId,
      )
    )
      stop(
        "匿名要求未关联到格式条款。",
        "Anonymity must reference a format requirement.",
      );
    for (const identifier of scope.anonymous.identifiers)
      await locate(identifier);
  }
  const finish = (verified: string, more: Partial<Finding> = {}): Finding => ({
    files: [...files.values()],
    verified,
    bidBasis: basisName,
    ...(notes.size && { outstanding: [...notes] }),
    ...more,
  });
  if (check === "tender")
    return finish(
      msg(
        "已登记标段条款与来源 · ",
        "Lot requirements and sources recorded · ",
      ) +
        scope.lot +
        " · " +
        ids.size,
    );
  const other = filenames.filter(
    (f) => path.resolve(cwd, f) !== path.resolve(cwd, basisName!),
  );
  if (check === "covered-quote") {
    if (scope.pricing === "review") {
      const pricing = other.filter((f) => !f.endsWith(".json"));
      if (!pricing.length)
        stop(
          "特殊计价需提供报价表或核对说明。",
          "Supply the schedule or review for special pricing.",
        );
      for (const name of pricing) await read(name);
      notes.add(
        msg(
          "特殊计价须按采购文件另行复核。",
          "Review special pricing against the tender.",
        ),
      );
      return finish(
        msg(
          "已收录特殊计价依据，待专业复核。",
          "Special pricing evidence recorded for review.",
        ),
      );
    }
    const priceItems = scope.requirements.filter((r) => r.kind === "price");
    if (!priceItems.length)
      stop(
        "范围索引没有须报价的采购项。",
        "No priced requirement in the accepted scope.",
      );
    const schedules: string[] = [];
    for (const candidate of other.filter((f) =>
      f.toLowerCase().endsWith(".csv"),
    )) {
      const [columns = []] = cells(
        (await read(candidate)).data.toString("utf8").replace(/^\uFEFF/u, ""),
      );
      if (
        columns.some((c) =>
          ["要求编号", "requirement_id"].includes(c.toLowerCase()),
        ) &&
        columns.some((c) =>
          ["单价来源文件", "rate_source"].includes(c.toLowerCase()),
        )
      )
        schedules.push(candidate);
    }
    if (schedules.length > 1)
      return stop(
        "请指明一份本标段的最终报价表。",
        "Supply a single final schedule for the lot.",
      );
    const [schedule] = schedules;
    if (!schedule)
      return stop("请提供分项报价 CSV。", "Supply the itemized price CSV.");
    const [head = [], ...values] = cells(
      (await read(schedule)).data.toString("utf8").replace(/^\uFEFF/, ""),
    );
    const col = (...names: string[]) => {
      const hits = head.flatMap((v, i) =>
        names.includes(v.toLowerCase()) ? [i] : [],
      );
      if (hits.length !== 1)
        return stop(
          "报价表缺少唯一列 · " + names[0],
          "Missing or ambiguous schedule column · " + names.at(-1),
        );
      return hits[0];
    };
    const code = col("要求编号", "requirement_id"),
      unit = col("单位", "unit"),
      qty = col("数量", "quantity"),
      item = col("项目", "item");
    const price = col("单价", "unit price", "unit_price"),
      priceFile = col("单价来源文件", "rate_source"),
      priceAt = col("单价位置", "rate_location"),
      priceQuote = col("单价原句", "rate_quote");
    const priced = new Set<string>();
    const rateFiles = new Set<string>();
    const byId = new Map(priceItems.map((r) => [r.id, r]));
    for (const v of values) {
      if (/^(合计|总计|total|grand total)$/i.test(v[item] ?? "")) continue;
      const id = v[code],
        original = byId.get(id);
      if (!original || priced.has(id))
        return stop(
          "重复或范围外的报价项 · " + id,
          "Duplicate or out-of-scope price · " + id,
        );
      if (
        !original.unit ||
        original.quantity === undefined ||
        clean(v[unit] ?? "") !== clean(original.unit) ||
        decimal(v[qty] ?? "", 6) !== decimal(original.quantity, 6)
      )
        stop(
          "数量或单位与招标范围不一致 · " + id,
          "Quantity or unit differs from the accepted scope · " + id,
        );
      const rateSource = ref.safeParse({
        file: v[priceFile],
        at: v[priceAt],
        quote: v[priceQuote],
      });
      if (
        !rateSource.success ||
        [schedule, basisName].some(
          (file) =>
            path.resolve(cwd, file) ===
            path.resolve(cwd, rateSource.data!.file),
        )
      )
        return stop(
          "单价须引用独立的报价依据 · " + id,
          "Reference the independent source for the unit price · " + id,
        );
      await locate(rateSource.data);
      rateFiles.add(path.resolve(cwd, rateSource.data.file));
      const printedRates =
        rateSource.data.quote
          .normalize("NFKC")
          .match(/-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g) ?? [];
      if (
        !printedRates.some((value) => {
          try {
            return decimal(value, 6) === decimal(v[price], 6);
          } catch {
            return false;
          }
        })
      )
        stop(
          "单价与所引原句不符 · " + id,
          "The cited passage does not support the unit price · " + id,
        );
      priced.add(id);
    }
    const missing = priceItems
      .filter((r) => !priced.has(r.id))
      .map((r) => r.id);
    if (missing.length)
      stop(
        "报价缺少采购项 · " + missing.join("、"),
        "Missing priced requirements · " + missing.join(", "),
      );
    const letters = [];
    for (const file of other) {
      if (
        file === schedule ||
        rateFiles.has(path.resolve(cwd, file)) ||
        !/\.(docx|md|txt)$/i.test(file)
      )
        continue;
      const body = await readText(file);
      if (body && bidTotalAmounts(body).length) letters.push(file);
    }
    if (!letters.length)
      return stop(
        "请提供含总报价的投标函。",
        "Supply the bid letter containing the total.",
      );
    const checked = await verifyWorkflowEvidence(
      "quote",
      cwd,
      [schedule, letters[0]],
      undefined,
      [],
      english,
    );
    for (const letter of letters.slice(1)) {
      const amounts = bidTotalAmounts((await readText(letter))!);
      if (
        amounts.some((amount) => amount !== decimal(checked.quoteTotal!, 2))
      ) {
        stop(
          "投标函中标明的总报价与分项合计不一致。",
          "A bid letter total differs from the itemized schedule.",
        );
      }
    }
    for (const f of checked.files) files.set(f.path, f);
    return finish(
      msg("采购范围已覆盖 · ", "Priced requirements reconciled · ") +
        checked.verified,
      { quoteTotal: checked.quoteTotal },
    );
  }
  const indexes = other.filter((f) => f.toLowerCase().endsWith(".json")),
    docs = other.filter((f) => f.toLowerCase().endsWith(".docx"));
  if (indexes.length !== 1 || !docs.length)
    stop(
      "请提供响应索引 JSON 和最终可编辑 Word 稿。",
      "Supply one response index JSON and the final editable Word volume(s).",
    );
  const responses = await json(indexes[0], responseSchema);
  if (scope.anonymous) {
    const anonymous = responses.anonymousVolumes ?? [];
    if (!anonymous.length)
      stop(
        "请指明实际交付的匿名分册。",
        "Identify the delivered anonymous volume(s).",
      );
    for (const name of anonymous) {
      if (!docs.includes(name))
        stop(
          "匿名分册不在交付文件中。",
          "An anonymous volume is missing from the delivery.",
        );
      const content = await readText(name);
      if (
        scope.anonymous.identifiers.some((r) =>
          clean(name + " " + content).includes(clean(r.quote)),
        )
      )
        stop(
          "匿名分册中出现了材料列明的身份信息 · " + name,
          "An identifying name appears in the anonymous volume · " + name,
        );
      notes.add(
        msg(
          "匿名分册的图片、页眉页脚及版式待目检 · ",
          "Visually check anonymous images, headers, footers and layout · ",
        ) + name,
      );
    }
  }
  const seen = new Set<string>();
  for (const r of responses.responses) {
    if (!ids.has(r.id) || seen.has(r.id))
      stop(
        "响应重复或不在招标范围 · " + r.id,
        "Duplicate or out-of-scope response · " + r.id,
      );
    seen.add(r.id);
    if (r.status !== "addressed") {
      if (!r.note)
        stop(
          "待补或偏差须说明原因 · " + r.id,
          "Explain the outstanding issue · " + r.id,
        );
      notes.add(r.id + " · " + r.note);
    } else if (!r.response)
      stop(
        "已响应的条款缺少成稿位置 · " + r.id,
        "Missing final passage · " + r.id,
      );
    if (r.response) {
      if (
        !docs.some(
          (f) => path.resolve(cwd, f) === path.resolve(cwd, r.response!.file),
        )
      )
        stop(
          "响应须指向交付的 Word 分册 · " + r.id,
          "Response must point to a final Word volume · " + r.id,
        );
      await locate(r.response);
    }
    for (const e of r.evidence ?? []) await locate(e);
  }
  const missing = [...ids].filter((k) => !seen.has(k));
  if (missing.length)
    stop(
      "成稿漏列条款 · " + missing.join("、"),
      "Missing responses · " + missing.join(", "),
    );
  for (const d of docs) await readText(d);
  if (totals.length) {
    let verifiedPrice = false;
    for (const d of docs) {
      const body = await readText(d);
      if (!body || !bidTotalAmounts(body).length) continue;
      const pass = await verifyWorkflowEvidence(
        "word",
        cwd,
        [d],
        body.trim().slice(0, 60),
        totals,
        english,
      );
      if (pass.verified) verifiedPrice = true;
    }
    if (!verifiedPrice)
      stop(
        "最终文件没有可核对的投标总价。",
        "No final volume contains a verifiable bid total.",
      );
  }
  return finish(
    msg("已定位成稿响应 · ", "Final responses located · ") +
      seen.size +
      (notes.size ? msg("，仍待处理 · ", ", outstanding · ") + notes.size : ""),
  );
}
