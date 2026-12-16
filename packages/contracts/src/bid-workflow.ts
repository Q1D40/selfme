import type { WorkbenchWorkflow } from "./workbench-workflow.ts";
const words = (zh: string, en: string) => ({ "zh-CN": zh, en });

export const bidWorkflow: WorkbenchWorkflow = [
  {
    id: "requirements",
    title: words("解读招标要求", "Read the tender"),
    requires: [],
    check: "tender",
    inputs: words(
      "招标文件、标段及已发布的补遗或澄清。",
      "Tender, lot and any issued addenda or clarifications.",
    ),
    output: words(
      "本标段有效文件、资格与实质条款、评分、格式和须报价的采购项。每项都记来源、定位和原句；补遗优先核对影响范围。",
      "Effective lot documents, eligibility, mandatory and scored requirements, format rules and priced items. Keep sources, locations and amended text.",
    ),
    acceptance: words(
      "每项必须响应的要求都能回到条款或页码，版本冲突单列。",
      "Each mandatory requirement has a clause or page reference; conflicting versions are identified.",
    ),
  },
  {
    id: "evidence",
    title: words("整理投标资料", "Assemble bidder evidence"),
    requires: ["requirements"],
    check: "review",
    inputs: words(
      "响应表、投标人的主体信息、资质、业绩、授权和证明材料。",
      "Response matrix, bidder identity, qualifications, references, authorizations and supporting records.",
    ),
    output: words(
      "证据索引与待补材料清单，注明影响的章节。",
      "Evidence index and outstanding materials linked to the relevant sections.",
    ),
    acceptance: words(
      "事实有材料支撑，缺件、有效期与签署状态有明确记录。",
      "Factual claims are traceable; missing evidence, validity dates and signatures are recorded.",
    ),
  },
  {
    id: "draft",
    title: words("编写商务与技术响应", "Draft the bid response"),
    requires: ["requirements"],
    check: "file",
    inputs: words(
      "招标格式、技术与服务要求、已有方案或半成稿。",
      "Required forms, technical and service specifications, existing plans or partial draft.",
    ),
    output: words(
      "含投标函、商务条款、技术方案和履约安排的可编辑章节稿。",
      "Editable bid letter, commercial response, technical proposal and delivery plan.",
    ),
    acceptance: words(
      "为设备写配置与偏离；为服务写人员、实施、异常处理和验收。与采购评分和投标人能力逐项对应，缺乏依据的承诺单列。",
      "Address equipment specifications or service staffing, delivery, incident handling and acceptance against the criteria and the bidder’s evidence. Identify unconfirmed commitments.",
    ),
  },
  {
    id: "pricing",
    title: words("编制与复算报价", "Prepare and reconcile prices"),
    requires: ["requirements"],
    check: "covered-quote",
    inputs: words(
      "计量单位、数量、经确认的单价、税费口径和报价格式。",
      "Quantities, units, confirmed prices, tax treatment and required pricing format.",
    ),
    output: words(
      "分项报价明细与相同口径的投标函总价。",
      "Itemized prices and the matching total in the bid letter.",
    ),
    acceptance: words(
      "缺价标为待补，原始单价有出处，逐行金额和投标总价一致。",
      "Missing prices remain open; unit prices have sources and the line amounts reconcile to the tendered total.",
    ),
  },
  {
    id: "assembly",
    title: words("整合标书正文与附件", "Assemble the bid and its attachments"),
    requires: ["evidence", "draft", "pricing"],
    check: "bid-document",
    inputs: words(
      "最新商务与技术稿、报价、有效附件及招标方格式要求。",
      "Current commercial and technical drafts, price schedule, exhibits and required forms.",
    ),
    output: words(
      "可编辑的投标文件 Word 稿及附件目录。",
      "Editable Word bid and exhibit index.",
    ),
    acceptance: words(
      "逐项定位最终响应、附件与未满足条件。需要暗标或分册时检查实际交付件。成稿、待补签与递交状态分别表达。",
      "Locate each response and outstanding condition in the final files. Check separate or anonymous volumes when required. Distinguish drafting, signing and submission.",
    ),
  },
  {
    id: "review",
    title: words("递交前复核", "Review for submission"),
    requires: ["assembly"],
    check: "review",
    inputs: words(
      "最新招标依据、待递交标书、分项报价及签署附件。",
      "Current tender requirements, assembled bid, final prices and signed exhibits.",
    ),
    output: words(
      "逐项复核结果、需修订的位置、待签事项与递交文件清单。",
      "Review findings, correction locations, outstanding signatures and delivery checklist.",
    ),
    acceptance: words(
      "关键偏差有出处和处置意见，未补签或未确认的事项单列，准备情况如实说明。",
      "Material deviations are sourced and addressed; outstanding signatures and confirmations are reported explicitly.",
    ),
  },
];
