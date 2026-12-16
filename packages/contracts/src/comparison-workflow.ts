import { z } from "zod";
import type {
  WorkbenchWorkflow,
  WorkflowEvidence,
} from "./workbench-workflow.ts";

const words = (zh: string, en: string) => ({ "zh-CN": zh, en });
export const comparisonWorkflow: WorkbenchWorkflow = [
  {
    id: "frame",
    title: words("明确问题与使用场景", "Frame the question and use case"),
    requires: [],
    check: "review",
    inputs: words(
      "一个待立项的想法、想改进的体验，或要做的选型决定。",
      "A product idea, an experience to improve or a buying decision.",
    ),
    output: words(
      "说清目标用户、共同场景和这次需要做的决定。立项时从用户要完成的工作出发。",
      "Identify the target users, shared use case and decision. For a launch study start with what users need to accomplish.",
    ),
    acceptance: words(
      "用户范围、地区、角色等会影响判断的条件已写明。",
      "State the audience, market, roles and other assumptions that affect the decision.",
    ),
  },
  {
    id: "investigate",
    title: words(
      "寻找现有方案并查证",
      "Find existing options and check evidence",
    ),
    requires: ["frame"],
    check: "review",
    inputs: words(
      "用户目前的做法、公开资料、已有访谈、报价或可操作的演示。",
      "Current practices, published material, existing interviews, quotes or interactive demos.",
    ),
    output: words(
      "立项时查找直接竞品和替代做法。定位、覆盖范围和重要差异附出处。比体验时用同一起点和目标，记录实际结果。",
      "For launch research find direct competitors and workarounds. Cite positioning, scope and important differences. For UX comparisons use the same start and goal and record the outcome.",
    ),
    acceptance: words(
      "区分产品说明、实际观察和推断。正文未披露或无法操作的部分，写清它会影响哪个判断。",
      "Distinguish documentation, observed behavior and inference. Explain which decision an inaccessible or undisclosed detail leaves open.",
    ),
  },
  {
    id: "compare",
    title: words("比较差异并给出建议", "Compare and recommend"),
    requires: ["investigate"],
    check: "comparison",
    inputs: words(
      "逐项发现、适用条件、来源和影响判断的例外。",
      "Findings, applicable conditions, supporting sources and exceptions.",
    ),
    output: words(
      "在对话中先说建议和理由。立项时写清值得先做什么、何时适合用现成方案，以及要验证的假设。对照里可回查原文，费用附上算式。",
      "Lead with a recommendation and its reasons. For launch research name the first step, when an existing solution fits, and the assumptions to test. Include original sources and reproduce costs when relevant.",
    ),
    acceptance: words(
      "各方案按同一组问题核对。立项建议引用有依据的差异，用户需求和付费意愿缺证据时列入待验证。",
      "Use shared criteria across options. Ground a launch recommendation in supported findings. Keep unverified demand and willingness to pay open.",
    ),
  },
  {
    id: "revise",
    title: words("条件变化后重新比较", "Revisit a changed condition"),
    requires: ["compare"],
    check: "comparison-update",
    inputs: words(
      "上次对照及发生变化的条件，例如团队人数、必需权限或新增候选。",
      "The last comparison and the changed condition, such as team size, required access or a new candidate.",
    ),
    output: words(
      "给出更新后的差异和建议，说明原结论是否改变。保留仍然适用的发现和查证日期。",
      "Explain what changed and whether the recommendation still holds. Retain applicable findings and their original evidence dates.",
    ),
    acceptance: words(
      "重新计算受影响的费用。新增产品也按原标准查证，未受影响的比较项和出处可以追溯。",
      "Recalculate affected costs. Check new candidates against the same criteria and retain unaffected findings and sources.",
    ),
  },
];

const label = z.string().trim().min(1).max(100);
const note = z.string().trim().min(1).max(750);
const labels = z.array(label).min(1).max(12);
const projectDecision = z
  .object({
    recommendation: label,
    nextStep: note,
    options: z
      .array(
        z
          .object({
            name: label,
            kind: z.enum(["competitor", "alternative"]),
          })
          .strict(),
      )
      .min(2)
      .max(12),
    basis: labels,
    checks: z
      .array(z.object({ assumption: note, method: note }).strict())
      .max(5),
  })
  .strict();
const source = z
  .object({
    id: label,
    title: z.string().trim().min(1).max(220),
    quote: z.string().trim().min(1).max(500),
    url: z.string().max(2048).optional(),
    file: z.string().max(1024).optional(),
    itemId: z.string().max(300).optional(),
    location: z.string().max(220).optional(),
  })
  .strict();
const price = z
  .object({
    currency: z.string().regex(/^[A-Z]{3}$/),
    unitPrice: z.string().regex(/^\d{1,9}(?:\.\d{1,6})?$/),
    units: z.number().int().min(0).max(1_000_000),
    minimum: z.number().int().min(0).max(1_000_000),
    increment: z.number().int().min(1).max(1_000_000),
    periods: z.number().int().min(1).max(120),
    terms: note,
  })
  .strict();
export const comparisonInputSchema = z
  .object({
    question: note.optional(),
    options: labels.optional(),
    criteria: labels.optional(),
    conclusion: note,
    reconsiderWhen: note,
    change: note.optional(),
    projectDecision: projectDecision.optional(),
    sources: z.array(source).max(60),
    findings: z
      .array(
        z
          .object({
            option: label,
            criterion: label,
            kind: z.enum(["documented", "observed", "inferred", "unknown"]),
            detail: note,
            sources: z.array(label).max(12),
            price: price.optional(),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();
export type ComparisonInput = z.infer<typeof comparisonInputSchema>;
export type ComparisonSource = ComparisonInput["sources"][number] & {
  checkedOn: string;
  origin: "web" | "material" | "observation";
  visualLocation?: boolean;
  evidence?: WorkflowEvidence;
};
export type ComparisonFinding = ComparisonInput["findings"][number] & {
  billedUnits?: number;
  total?: string;
};
export interface ComparisonDocument {
  question: string;
  options: string[];
  criteria: string[];
  conclusion: string;
  reconsiderWhen: string;
  change?: string;
  projectDecision?: ComparisonInput["projectDecision"];
  sources: ComparisonSource[];
  findings: ComparisonFinding[];
}

const currencies = new Set(Intl.supportedValuesOf("currency"));
export function comparisonCost(
  price: NonNullable<ComparisonFinding["price"]>,
  en: boolean,
) {
  if (!currencies.has(price.currency))
    throw Error(
      en
        ? "Use an ISO currency code for the quoted price."
        : "请写明报价所用的币种。",
    );
  const billedUnits =
    price.minimum +
    Math.ceil(Math.max(0, price.units - price.minimum) / price.increment) *
      price.increment;
  const digits = new Intl.NumberFormat("en", {
    style: "currency",
    currency: price.currency,
  }).resolvedOptions().maximumFractionDigits!;
  const [whole, fraction = ""] = price.unitPrice.split(".");
  const scale = 10n ** BigInt(fraction.length);
  const minor =
    (BigInt(whole + fraction) *
      BigInt(billedUnits) *
      BigInt(price.periods) *
      10n ** BigInt(digits) +
      scale / 2n) /
    scale;
  const str = minor.toString().padStart(digits + 1, "0");
  return {
    billedUnits,
    total: digits ? str.slice(0, -digits) + "." + str.slice(-digits) : str,
  };
}

const escape = (value: string) =>
  value.replace(/[\r\n]+/g, " ").replace(/[\\`*_{}[\]()<>|#!~]/g, "\\$&");
function sourceLink(source: ComparisonSource) {
  const title = escape(source.title);
  return source.url
    ? "[" +
        title +
        "](<" +
        source.url.replace(/</g, "%3C").replace(/>/g, "%3E") +
        ">)"
    : title;
}

export function comparisonMarkdown(doc: ComparisonDocument, en: boolean) {
  const t = (zh: string, english: string) => (en ? english : zh);
  const kinds = {
    documented: t("资料说明", "Documented"),
    observed: t("实际观察", "Observed"),
    inferred: t("推断", "Inference"),
    unknown: t("待确认", "Unconfirmed"),
  };
  const lines: string[] = [];
  const decision = doc.projectDecision;
  if (decision)
    lines.push(
      "## " + t("立项判断", "Launch decision"),
      "",
      "**" + escape(decision.recommendation) + "**",
      "",
    );
  lines.push(escape(doc.conclusion), "");
  if (doc.change)
    lines.push(t("本次变化", "What changed") + " · " + escape(doc.change), "");
  if (decision) {
    const originals = decision.basis
      .map((id) => doc.sources.find((source) => source.id === id)!)
      .map(sourceLink);
    lines.push(
      escape(decision.nextStep),
      "",
      t("判断依据", "Basis for the decision") + " · " + originals.join(" · "),
      "",
      "## " + t("竞品与替代方案", "Competitors and alternatives"),
      "",
      ...decision.options.map(
        (option) =>
          "- **" +
          escape(option.name) +
          "** · " +
          (option.kind === "competitor"
            ? t("直接竞品", "Direct competitor")
            : t("替代方案", "Alternative")),
      ),
      "",
    );
  }
  for (const criterion of doc.criteria) {
    lines.push("## " + escape(criterion), "");
    for (const option of doc.options) {
      const row = doc.findings.find(
        (f) => f.option === option && f.criterion === criterion,
      )!;
      lines.push(
        "**" + escape(option) + "** · " + kinds[row.kind] + "  ",
        escape(row.detail),
      );
      if (row.price) {
        const p = row.price;
        lines.push(
          "",
          escape(p.terms),
          "",
          escape(
            p.currency +
              " " +
              p.unitPrice +
              " × " +
              row.billedUnits +
              " × " +
              p.periods +
              " = " +
              p.currency +
              " " +
              row.total,
          ),
        );
      }
      for (const id of row.sources) {
        const src = doc.sources.find((s) => s.id === id)!;
        const ref = sourceLink(src);
        lines.push(
          "",
          ref +
            " · " +
            src.checkedOn +
            (src.location ? " · " + escape(src.location) : "") +
            (src.visualLocation
              ? " · " +
                t("按位置查阅原件", "Check the marked location in the original")
              : ""),
          "> " + escape(src.quote),
        );
      }
      lines.push("");
    }
  }
  if (decision?.checks.length) {
    lines.push("## " + t("先验证什么", "What to validate first"), "");
    for (const check of decision.checks)
      lines.push(
        "**" + escape(check.assumption) + "**",
        "",
        escape(check.method),
        "",
      );
  }
  lines.push(
    "## " + t("什么会改变建议", "What would change the recommendation"),
    "",
    escape(doc.reconsiderWhen),
  );
  return lines.join("\n");
}
