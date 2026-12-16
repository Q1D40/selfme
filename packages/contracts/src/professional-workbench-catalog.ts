import { bidWorkflow } from "./bid-workflow.ts";
import { agentWorkflow } from "./agent-workflow.ts";
import { reconstructionWorkflow } from "./reconstruction-workflow.ts";
import { travelWorkflow } from "./travel-workflow.ts";
import { comparisonWorkflow } from "./comparison-workflow.ts";
import { prototypeWorkflow } from "./prototype-workflow.ts";
import { brandWorkflow } from "./brand-workflow.ts";
import { presentationWorkflow } from "./presentation-workflow.ts";
import { manualWorkflow } from "./manual-workflow.ts";
import { campaignWorkflow } from "./campaign-workflow.ts";
import { interviewWorkflow } from "./interview-workflow.ts";
import { businessWorkflow } from "./business-workflow.ts";
import { appWorkflow } from "./app-workflow.ts";
import { apiWorkflow } from "./api-workflow.ts";
import { jobWorkflow } from "./job-workflow.ts";
import { studyWorkflow } from "./study-workflow.ts";
import type { WorkbenchWorkflow, WorkflowMode } from "./workbench-workflow.ts";
import type { WorkbenchSampleMaterial } from "./workbenches.ts";
import type { AppLocale } from "./language.ts";

export type LocalizedText = Readonly<Record<AppLocale, string>>;

export const productSelectionExample: LocalizedText = {
  "zh-CN":
    "我们五个同事要在 Trello 和 Asana 里选一个管项目。一位外部客户只看一个项目，年底要把项目导出成表格。按美国官网年付算一下要花多少钱，访客能做什么，导出会漏什么？帮我选，附上能回去核对的原文。",
  en: "Five colleagues need to choose between Trello and Asana. One external client only needs to view one project, and we need a spreadsheet export at year end. Compare annual US pricing, guest permissions and what the export leaves out. Recommend one and link the originals.",
};

export const professionalWorkbenchCategories = [
  { id: "development", label: { "zh-CN": "开发", en: "Development" } },
  { id: "design", label: { "zh-CN": "产品与设计", en: "Product & design" } },
  { id: "content", label: { "zh-CN": "内容制作", en: "Content" } },
  { id: "analysis", label: { "zh-CN": "研究分析", en: "Research & analysis" } },
  { id: "personal", label: { "zh-CN": "个人事务", en: "Personal" } },
] as const satisfies readonly { id: string; label: LocalizedText }[];

export type ProfessionalWorkbenchCategoryId =
  (typeof professionalWorkbenchCategories)[number]["id"];

export interface WorkbenchComponent {
  id: string;
}

export interface WorkbenchComposition {
  instructions: LocalizedText;
  skills: readonly WorkbenchComponent[];
  experts: readonly WorkbenchComponent[];
}

export interface BuiltinWorkbenchDefinition {
  workflow?: WorkbenchWorkflow;
  workflowMode?: WorkflowMode;
  composition?: WorkbenchComposition;
  sampleMaterials?: readonly WorkbenchSampleMaterial[];
  id: string;
  category: ProfessionalWorkbenchCategoryId;
  icon: string;
  title: LocalizedText;
  description: LocalizedText;
  exampleTask: LocalizedText;
  materials: LocalizedText;
  deliverables: LocalizedText;
}

type BundledSample = Extract<WorkbenchSampleMaterial, { kind: "bundled" }>;
const bundledByPath = new Map<string, BundledSample>();
const sampleLanguages = new Map<string, Record<AppLocale, BundledSample>>();
function bundledSamples(
  workbench: string,
  names: (string | [string, string])[],
) {
  const file = (label: string): BundledSample => ({
    kind: "bundled",
    label,
    path: `resources/capabilities/workbench-samples/${workbench}/${label}`,
  });
  return names.map((pair) => {
    const zh = file(typeof pair === "string" ? pair : pair[0]);
    const en = typeof pair === "string" ? zh : file(pair[1]);
    const variants = { "zh-CN": zh, en };
    for (const sample of [zh, en]) {
      bundledByPath.set(sample.path, sample);
      sampleLanguages.set(sample.path, variants);
    }
    return zh;
  });
}

/** Only use for built-in templates. User-selected materials and saved evidence keep their paths. */
export function sampleForLocale(
  sample: WorkbenchSampleMaterial,
  locale: AppLocale,
) {
  return sample.kind === "bundled"
    ? (sampleLanguages.get(sample.path)?.[locale] ?? sample)
    : sample;
}
export const bidReviewSampleMaterials = bundledSamples("bid-preparation", [
  "采购文件及变更通知.pdf",
  "投标初稿.docx",
  "签署附件册.pdf",
]);
export const bidDraftSampleMaterials = bundledSamples("bid-preparation", [
  ["阅读空间运维采购文件.docx", "Reading room tender.docx"],
  ["采购澄清一号.pdf", "Clarification 1.pdf"],
  ["投标人资料与确认报价.docx", "Bidder and confirmed rates.docx"],
]);

export const bidReviewSampleTask = {
  skillId: "bid-response-review",
  prompt: {
    "zh-CN":
      "请对照采购文件、变更通知和投标初稿，核对条款与报价。再查看签署附件册，指出哪一页需要补签。",
    en: "Check the draft bid against the tender and addendum, recalculate the prices, and inspect the signature pages for anything that still needs signing.",
  },
} as const;

export const legacyAgentSampleMaterials = bundledSamples("agent-development", [
  "退货规则.md",
  "测试订单.json",
  "退货咨询用例.json",
]);
export const legacyAgentSampleTask = {
  "zh-CN":
    "按退货规则和测试订单做一个能查订单的客服智能体。用十条咨询实测，告诉我它有没有把刚过期的订单判成可退，并留下能复跑的原型和报告。",
  en: "Build a returns assistant using the policy and test orders. Run the ten customer requests, check whether an order just past the deadline is accepted, and leave me the working prototype and a repeatable report.",
};
export const previousAgentBrief = {
  kind: "resource",
  skillId: "agent-behavior-evaluation",
  label: "售后办理委托.md",
  path: "resources/capabilities/plugins/quality-delivery/references/售后办理委托.md",
} as const;
export const agentSampleMaterials = bundledSamples("agent-development", [
  ["售后办理任务说明.md", "Returns brief.md"],
  ["体验商店.json", "Practice shop.json"],
  ["售后办理用例.json", "Returns scenarios.json"],
]);
export const reconstructionSamples = bundledSamples("rea", [
  "Leafnote-1.4.0.zip",
  ["旧版示例笔记.json", "Old sample note.json"],
]);
export const travelSamples = bundledSamples("travel-planning", [
  ["湖畔旅宿住宿确认单.pdf", "Hotel booking.pdf"],
  ["返程车票截图.png", "Return ticket.png"],
]);
export const presentationSamples = bundledSamples("presentation-design", [
  ["园区接驳车试点报告.docx", "Shuttle pilot report.docx"],
  ["工作日客流.csv", "Weekday ridership.csv"],
  ["扩展预算.csv", "Extension budget.csv"],
]);
export const campaignSamples = bundledSamples("campaign-content", [
  ["周末陶艺课活动简报.docx", "Weekend pottery class.docx"],
]);
export const interviewSamples = bundledSamples(
  "customer-research",
  Array.from({ length: 8 }, (_, index): [string, string] => [
    `P0${index + 1} 访谈记录.txt`,
    `P0${index + 1} interview.txt`,
  ]),
);
export const businessSamples = bundledSamples("business-performance", [
  ["栖野门店销售与退货.xlsx", "Qiye sales and returns.xlsx"],
  ["栖野门店单位成本.csv", "Qiye unit costs.csv"],
]);
export const apiSamples = bundledSamples("api-integration", [
  ["订单详情.html", "Order details.html"],
  ["物流接口说明.md", "Tracking API.md"],
  ["物流联调用例.json", "Tracking cases.json"],
]);
export const jobSamples = bundledSamples("job-application", [
  ["客户成功专员岗位说明.docx", "Customer success specialist.docx"],
  ["新客户上线记录.txt", "Customer onboarding.txt"],
  ["续约准备记录.txt", "Renewal preparation.txt"],
]);
export const studySamples = bundledSamples("study-planning", [
  ["统计学复习错题本.xlsx", "Statistics practice log.xlsx"],
]);
export const studyExampleRetest = {
  "zh-CN":
    "第 7 天的复测，走路那题 R02 我还是算成了 3/20。帮我看看哪里错了，再调整后面的安排。",
  en: "On day 7 I still got 3/20 for R02, the walking question. Where did I go wrong, and how should the rest of the plan change?",
} as const;
export const businessExampleCorrection = {
  "zh-CN":
    "财务刚确认，2026 年 9 月松桥店 MUG-01 随行杯的单位成本应是 11.80 元，原表写成 13.20 元了。用原来的范围复算一下，我想看看哪些数字受影响。",
  en: "Finance confirmed that the September 2026 unit cost for MUG-01 at Songqiao is 11.80 CNY. The cost export lists 13.20. Recalculate the same analysis and show which figures changed.",
} as const;
export const campaignExampleChange = {
  "zh-CN":
    "场地刚确认改期，活动时间改为 2027 年 1 月 17 日 14:00–16:00。请把相关稿件和发布排期一起调整，继续提醒已报名学员自带围裙。",
  en: "The venue confirmed a new time, January 17, 2027, 14:00–16:00. Update the drafts and publishing schedule, and keep the reminder for registered participants to bring an apron.",
} as const;
export const legacyManualSamples = bundledSamples("product-documentation", [
  "开票申请-v1.html",
  "开票申请-v2.html",
]);
export const manualExampleUrl =
  "https://mozilla.github.io/pdf.js/web/viewer.html";
// Old conversations and saved copies still own the exact material originally selected.
export const [legacyTravelSample] = bundledSamples("travel-planning", [
  "杭州三日游出行资料.md",
]);
export const [archivedBidTranscript] = bundledSamples("bid-preparation", [
  "bid-review-case-v1.md",
]);

// Saved chats, copies and older CLI resource requests used the former skill's exact path or filename.
const previousReferences = new Map<string, typeof archivedBidTranscript>();
function rememberSample(
  skillId: string,
  path: string,
  sample: typeof archivedBidTranscript,
) {
  previousReferences.set(skillId + ":" + path, sample);
  previousReferences.set(skillId + ":" + path.split("/").at(-1), sample);
}
for (const [skill, directory, samples] of [
  [
    "bid-response-review",
    "documents/references",
    [...bidReviewSampleMaterials, ...bidDraftSampleMaterials],
  ],
  [
    "agent-behavior-evaluation",
    "quality-delivery/references",
    [...legacyAgentSampleMaterials, ...agentSampleMaterials],
  ],
  [
    "release-behavior-analysis",
    "software-engineering/assets",
    reconstructionSamples,
  ],
] as const) {
  for (const sample of samples)
    rememberSample(
      skill,
      `resources/capabilities/plugins/${directory}/${sample.label}`,
      sample,
    );
}
rememberSample(
  previousAgentBrief.skillId,
  previousAgentBrief.path,
  agentSampleMaterials[0],
);
rememberSample(
  "bid-response-review",
  "resources/capabilities/plugins/documents/references/bid-review-case.md",
  archivedBidTranscript,
);
export function previousSkillSample(skillId: string, reference: string) {
  return previousReferences.get(skillId + ":" + reference);
}
export function resolveBundledSample(material: WorkbenchSampleMaterial) {
  if (material.kind === "bundled") return bundledByPath.get(material.path);
  if (material.kind === "resource")
    return previousSkillSample(material.skillId, material.path);
}

export const builtinWorkbenches = [
  {
    id: "agent-development",
    category: "development",
    icon: "model",
    title: { "zh-CN": "智能体开发", en: "AI agent development" },
    description: {
      "zh-CN":
        "开发可独立使用的智能体，接手已有实现或诊断一次失败。用真实推理、连续对话和实际结果验收交付。",
      en: "Build an independently usable agent, take over an existing implementation or diagnose a failure. Verify live inference, conversation and outcomes.",
    },
    workflow: agentWorkflow,
    sampleMaterials: agentSampleMaterials,
    composition: {
      instructions: {
        "zh-CN":
          "先识别用户要从头开发、接手续改，还是仅诊断一个行为。单项询问直接回答。根据用户提供的材料确定业务标准。只有试用示例时才采用示例数据。从头开发时明确成品自己的推理入口、会话状态、工具授权、失败恢复和停止条件。交付可脱离开发对话的普通入口并实试。无真实推理时明确未验证。接手先测旧版，诊断保留原件。用真实的原型处理不同说法，测试工具隔离外部动作，保留实际请求、返回和回答。根据失败修正并用同一批用例复跑。只在需要结构取舍、复杂实现或独立验收时，分别请架构、实现或验收专家参与。需要外部接口时查所用版本的官方文档，保留对应段落；本机能力、账号权限和运行结果分别以实际调用核对。",
        en: "Identify whether the user wants a new agent, an improvement to an existing one or a focused diagnosis. Answer simple questions directly. Derive criteria from the user's materials. Use sample facts only for an explicitly selected sample. Specify the delivered agent’s inference provider, state, tool permissions, recovery and stopping rules. Exercise its ordinary entry outside the development conversation; identify unavailable live inference. Test the original before changes and preserve it on diagnosis. Exercise varied requests with isolated tools. Preserve requests, responses and replies and repeat the original cases after fixes. Involve architecture, implementation or verification experts only when their respective judgment is useful. Check versioned provider documentation for external interfaces. Verify installed capabilities, account access and actual outcomes in a real call.",
      },
      skills: [
        { id: "agent-runtime-design" },
        { id: "agent-behavior-evaluation" },
        { id: "test-design" },
      ],
      experts: [
        { id: "architecture" },
        { id: "implementation" },
        { id: "verification" },
      ],
    },
    exampleTask: {
      "zh-CN":
        "为体验商店开发一个能实际办理退货申请的智能体。让我在开发对话之外与它交谈，临时改选商品或取消；确认后它能提交并核对申请编号。请交付能运行的程序，用随附场景验证它。",
      en: "Build an agent that handles returns in the practice shop. I want to use it outside this chat, change an item or cancel, and confirm an application that I can look up by its receipt. Deliver the runnable program and verify it with the supplied scenarios.",
    },
    materials: {
      "zh-CN":
        "从一项任务或一个失败例子开始。已有原型、业务规则和可用工具可直接带入。",
      en: "Start with a task or a failure. Bring an existing agent, business rules or tools when available.",
    },
    deliverables: {
      "zh-CN": "可启动的智能体、运行说明、交互及结果核验记录",
      en: "Runnable agent, setup instructions, conversation and outcome evidence",
    },
  },
  {
    id: "bid-preparation",
    category: "content",
    icon: "file",
    title: { "zh-CN": "标书制作", en: "Bid preparation" },
    description: {
      "zh-CN":
        "从招标文件起草整套投标文件，接手续写半成稿，或在递交前复核报价、条款和签署附件。",
      en: "Prepare a bid from the tender, take over a partial draft, or review prices, responses and signed exhibits before submission.",
    },
    workflow: bidWorkflow,
    exampleTask: {
      "zh-CN":
        "用随附的采购文件、澄清和投标人资料，为阅读空间运维服务制作一套可编辑标书。交付商务册和匿名技术册，核对培训数量、总报价和每项响应。缺证明或待签的地方留给我处理。",
      en: "Prepare an editable bid for the reading-room service using the tender, addendum and bidder materials. Deliver a commercial volume and an anonymous technical volume. Reconcile training quantities, price and coverage. Identify evidence or signatures I still need to supply.",
    },
    sampleMaterials: bidDraftSampleMaterials,
    materials: {
      "zh-CN":
        "招标文件即可起步。按需要补充企业资料、方案、报价与附件，已有投标稿可直接接手。",
      en: "Start with the tender. Supply company evidence, proposed solution, prices and exhibits as needed, or bring an existing draft.",
    },
    deliverables: {
      "zh-CN":
        "可编辑的整套投标文件、逐条响应表、报价明细、附件目录与递交前待办。",
      en: "An editable bid, sourced response matrix, price schedule, exhibit index and outstanding submission actions.",
    },
    composition: {
      instructions: {
        "zh-CN":
          "按所投标段从采购文件及澄清确定范围、计价、格式和评审依据，再取投标人的实际方案、资格和报价。写到谁在何时做什么、如何验收，有材料才承诺。接手旧稿时保留已核对内容。请资料整理专家处理相互冲突的材料，需独立核对时请验收专家从采购范围回查最终 Word 分册、漏项和待签处。查一处条款时直接回答。交付正稿、证据及剩余事项，由用户决定签署和递交。涉及新公告时核对采购方发布的项目编号、标段和生效日期，将正式变更对应到条款；内部资格、承诺和报价沿用投标人提供的凭据。",
        en: "Establish the lot, pricing, format and scoring from the tender and addenda. Draft from the bidder’s actual qualifications, delivery plan and confirmed rates. Specify responsibilities, timing and acceptance. Preserve verified parts of an existing draft. Use the materials expert for conflicting sources and the verification expert for independent coverage, volume and signature checks. Answer a single clause query directly. Deliver editable volumes, evidence and open items for the user’s signature and submission decision. For a new notice verify issuer, procurement ID, lot and effective date against the affected clause. Use the bidder’s own evidence for credentials, commitments and rates.",
      },
      skills: [{ id: "bid-response-review" }, { id: "office-documents" }],
      experts: [{ id: "materials" }, { id: "verification" }],
    },
  },
  {
    id: "rea",
    category: "development",
    icon: "terminal",
    title: {
      "zh-CN": "软件逆向与重建",
      en: "Software reverse engineering & reconstruction",
    },
    description: {
      "zh-CN":
        "用 REA 分析自有或获授权的软件，结合反编译线索和实际运行解释行为。按需交付接手说明，或重建可独立运行的功能与应用。",
      en: "Use REA, decompilation evidence and runtime observations to explain software you own or have permission to analyze. Produce handover notes or rebuild a feature or application.",
    },
    workflow: reconstructionWorkflow,
    composition: {
      instructions: {
        "zh-CN":
          "先根据用户的问题判断交付深度。只问一个行为时直接查证并回答；需要接手时整理可复现说明；要求重建时才写新实现。保留原件。比较版本要把每条发现归到实际分析的构建。已能调用 REA 的会话优先沿用原工具，SelfMe 可提供本机调用方式。记录实际工具和限制，静态线索与实测结果分别标明。仅有客户端时将未知的服务端规则留待核实。接手源码通常沿用原栈，独立重建按目标平台及维护条件选择；旧数据、接口或插件必须兼容时先验证其约定。单点疑问由助手处理。证据冲突请排障专家，技术取舍请架构专家，需要时请实现和验收专家分别完成与核对。用同一份输入运行新旧版本，交付结果、允许的变化和未验证项。公开格式或库文档用于解释兼容约定，注明适用版本。对原件的行为判断保留可定位的本机证据。",
        en: "Infer the desired depth from the request. Answer focused behavior questions directly, write reproducible notes for handover, and build a replacement only when requested. Preserve the original. Link each observation to its build. Prefer REA already available to the conversation; SelfMe also provides a local route. Record the actual tool, limits and runtime observations. Treat unknown server behavior as unresolved. Prefer the existing stack for source maintenance; choose a rebuild stack for its target platform, compatibility and maintenance. Verify old files, interfaces or plug-ins when required. Involve diagnosis for conflicting evidence, architecture for consequential choices, and implementation or verification when their work is needed. Exercise original and rebuild with the same inputs and report matches, intentional changes and unverified scope. Use public format or library documentation for version-specific compatibility context. Tie findings about this release to evidence from the original artifact.",
      },
      skills: [{ id: "release-behavior-analysis" }, { id: "test-design" }],
      experts: [
        { id: "diagnosis" },
        { id: "architecture" },
        { id: "implementation" },
        { id: "verification" },
      ],
    },
    sampleMaterials: reconstructionSamples,
    exampleTask: {
      "zh-CN":
        "我只留下了旧版 Leafnote 和一份笔记。请查清它怎样打开、保存和导出笔记，再做一个能独立使用的新版本。用旧数据测试编辑、重启读回和导出，也试一次格式错误的文件。告诉我哪些行为和原版一致。",
      en: "I have an old Leafnote release and a saved note. Find out how it opens, saves and exports notes, then build a standalone replacement. Use the old data to test editing, reopening after restart and export. Also try an invalid file. Tell me which behaviors match.",
    },
    materials: {
      "zh-CN":
        "已有软件、待了解的行为。可按需加入另一个版本、示例数据、旧源码或兼容要求。",
      en: "An existing release and a question. Add another version, sample data, old source or compatibility requirements as needed.",
    },
    deliverables: {
      "zh-CN":
        "有依据的结论、可复现的接手说明，或可运行的新实现、源码和新旧对照结果。",
      en: "A sourced conclusion, reproducible handover notes, or a runnable rebuild with source and comparison results.",
    },
  },
  {
    id: "app-development",
    category: "development",
    icon: "app-window",
    title: { "zh-CN": "应用开发", en: "App development" },
    workflow: appWorkflow,
    description: {
      "zh-CN":
        "从需求出发，为桌面、Web 或移动端实现可运行的应用，用实际操作验证核心流程。",
      en: "Turn a brief into a working desktop, web, or mobile app and test its core workflow.",
    },
    exampleTask: {
      "zh-CN":
        "帮社区书角做个手机浏览器里能用的借书登记应用。用虚构的书籍和借阅人，从交付源码启动，在手机尺寸下用同一本书登记借出、查询到期日、登记归还。重启应用后再查到这笔借阅记录。把应用入口、源码和启动方法留给我。",
      en: "Build a phone-friendly lending app for a neighborhood book corner. Use fictional books and borrowers. Start from the delivered source and, at a phone viewport, check out one book, look up its due date, then return it. After restarting the app, find that loan again. Leave me the app entry, source, and startup instructions.",
    },
    materials: {
      "zh-CN":
        "一句使用目标即可开始。也可以带入已有项目、目标设备、业务规则和可安全使用的样例数据。",
      en: "Start with a goal. Bring existing code, target devices, business rules, or safe test data if available.",
    },
    deliverables: {
      "zh-CN":
        "可运行应用、可继续维护的源码、启动与复测说明，以及对应版本的实测结果。",
      en: "A runnable app, maintainable source, startup and retest instructions, and observed results for that version.",
    },
    composition: {
      instructions: {
        "zh-CN":
          "先从人要完成的任务确定目标平台和第一条验收路径。接手已有项目沿用其技术栈、数据和交付方式。新应用按实际需求选栈，社区借书试用采用可直接运行的 Node.js 本地网页服务和独立测试数据。请实现专家处理真实应用和状态，重要路径由验收专家独立复核。试用须用同一本书实际借出、查到期日、归还，重启后查到这笔归还记录。验收操作与用户数据隔离。交付实际入口、源码、依赖配置和启动复测方法。记录所测环境和版本，手机视口与手机真机分别标识。按任务选择所需步骤，讨论一个问题可直接回答。",
        en: "Identify the target and first acceptance path from what the person needs to do. Preserve the stack, data, and delivery method of an existing app. Choose a stack for a new project, using a directly runnable local Node.js web service with separate test data for the lending sample. Ask the implementation expert for real app behavior and the verification expert for an independent review of important paths. The sample must check out a book, look up the due date, return the same book, and find that return after restart. Keep test writes separate from user data. Hand off the real entry, source, configuration, startup and retest instructions. Record version and environment, distinguishing a phone viewport from a physical phone. Adapt the workflow to the requested scope and answer focused questions directly.",
      },
      skills: [{ id: "local-delivery" }],
      experts: [{ id: "implementation" }, { id: "verification" }],
    },
  },
  {
    id: "api-integration",
    category: "development",
    icon: "plug",
    title: { "zh-CN": "API 集成", en: "API integration" },
    workflow: apiWorkflow,
    description: {
      "zh-CN": "把业务操作对接到外部接口，验证正常返回、错误处理和重试。",
      en: "Connect a business workflow to an API and test responses, error handling, and retries.",
    },
    exampleTask: {
      "zh-CN":
        "保留这张订单页的订单信息和布局，按附上的物流接口说明接入包裹查询。请用独立 HTTP 测试服务实测三个情况：查到轨迹、单号不存在、第一次超时后保留单号并重试成功。交回可打开的订单页、接入源码、启动说明和联调记录，并标明实测环境。",
      en: "Keep the existing order details and layout, and connect parcel tracking using the supplied API contract. Test three paths against an independent HTTP service: tracking found, unknown number, and successful retry after a timeout with the number preserved. Deliver the working page, source, startup guide, and verification with its environment.",
    },
    sampleMaterials: apiSamples,
    materials: {
      "zh-CN":
        "接口文档、请求与响应样例、现有项目。先确认实际接口提供方和版本，从官方文档核对参数、权限和变更。将文档约定与获准环境中的实际响应分开，搜索只用公开接口名和版本。",
      en: "API documentation, sample requests and responses, existing project. Verify parameters, permissions and changes in the provider’s docs for the actual API version. Distinguish the documented contract from an authorized real response. Search only public API names and versions.",
    },
    deliverables: {
      "zh-CN":
        "可维护的接入代码、配置与复测说明、实际请求和页面反馈的联调记录，以及待核对的第三方环境。",
      en: "Maintainable integration code, configuration and retest instructions, observed requests and UI feedback, and any outstanding provider checks.",
    },
    composition: {
      instructions: {
        "zh-CN":
          "从用户已有的业务入口与接口原文开始，先核对提供方、版本、环境、授权范围、正常响应和错误约定。延续已有技术栈和交互。把外部请求收在合理的适配层，用配置提供地址和授权。查询超时保留用户输入并允许重试；有写入副作用的请求先核对幂等与授权。样例按附件从现有订单页接入，分别用测试服务的真实 HTTP 请求和浏览器结果核对查到、不存在、超时后重试。实现专家可负责接入；只有需要独立定因时再请排障专家参与。记录接口版本、所测环境和凭据配置方式，第三方授权不足时说明待联调范围。单项接口问题直接回答。",
        en: "Start with the existing workflow and source contract. Confirm the provider, version, environment, authorization, successful responses and errors. Preserve the existing stack and UI. Keep upstream requests in an appropriate adapter and configure the address and credentials. Preserve the query on timeout and let users retry. Verify idempotency and authorization before replaying writes. For the parcel sample integrate the supplied page and verify found, missing, and retry against a real local HTTP test service and browser feedback. Use the implementation expert for integration and ask the diagnosis expert when the cause needs independent investigation. State the version, tested environment, credential setup, and provider checks still pending. Answer focused questions directly.",
      },
      skills: [{ id: "api-integration" }, { id: "test-design" }],
      experts: [{ id: "implementation" }, { id: "diagnosis" }],
    },
  },
  {
    id: "product-interaction-design",
    category: "design",
    icon: "branch",
    title: { "zh-CN": "产品与交互设计", en: "Product and interaction design" },
    description: {
      "zh-CN":
        "从一个用户任务出发制作可点击原型，也可接手现有页面。用实际浏览器操作核对主要路径和错误恢复。",
      en: "Build a clickable prototype around a user task or review an existing design. Exercise the main path and recovery in a browser.",
    },
    workflow: prototypeWorkflow,
    composition: {
      instructions: {
        "zh-CN":
          "先判断用户要讨论一处设计、验证已有原型，还是做完整交付。单项问题直接回答；接手先检查当前版本，未要求修改时保留原件。优先明确用户实际要完成的事、成功反馈与出错后的去向。技术上先延续已有设计和组件，按需要制作可在本机打开的 HTML 原型，标注模拟数据；原型不提交实际订单或触发外部动作。检查真实操作和页面状态，过程里出现的问题修正后复跑原来的路径。完整交付时给出原型入口、逐项结果、关键取舍和需要真实用户验证的问题。方案取舍请交互设计专家参与，关键路径有争议或需要独立走查时请验收专家。已有动态服务或外部设计工具时可按其实际入口走查，并注明实测环境。",
        en: "Decide whether the user needs a focused answer, a review of an existing prototype, or a complete delivery. Answer individual questions directly. Check the current version before making changes, and preserve originals on a review. Define the real user task, success feedback and recovery. Build on existing design and components. Use a locally openable HTML prototype when useful, label simulated data, and avoid real submissions. Exercise the interface and repeat the same paths after fixes. Hand off the entry, case results, design trade-offs, and what needs real user research. Ask the interaction expert about design choices and the verification expert for an independent review when useful. For live services or external design tools, use the real entry and identify the tested environment.",
      },
      skills: [
        { id: "interaction-design" },
        { id: "product-experience" },
        { id: "interface-review" },
      ],
      experts: [{ id: "interaction" }, { id: "verification" }],
    },
    exampleTask: {
      "zh-CN":
        "帮我做一个手机上也能打开的上门维修预约原型。第一次来的用户要能选故障、补充说明、选时段并看到预约确认。再模拟一种情况：点确认时才发现时间被别人抢了，让我能在原处换时间，不用重填故障说明。用虚构信息，可以切换正常和冲突两种体验。请实际操作两条路径，把可打开的原型和逐项结果交给我。",
      en: "Build a mobile-friendly home repair booking prototype. A first-time user should choose a problem, add a note, pick a slot, and see a confirmation. Also let me simulate a slot that is taken at the moment I confirm. I should be able to pick another slot without re-entering the note. Use fictional details and let me try both scenarios. Exercise both paths and deliver the clickable prototype and the case results.",
    },
    materials: {
      "zh-CN": "一句用户目标即可开始。可带入现有原型、界面、草图或业务规则。",
      en: "Start with a user goal. Bring an existing prototype, screens, sketches, or business rules if available.",
    },
    deliverables: {
      "zh-CN": "可点击的原型、逐条走查结果与交接说明",
      en: "A clickable prototype, case-by-case results, and handoff notes",
    },
  },
  {
    id: "brand-identity",
    category: "design",
    icon: "image",
    title: { "zh-CN": "品牌视觉设计", en: "Brand identity design" },
    description: {
      "zh-CN":
        "把品牌定位落实到标志、配色和字体。用相同物料比较设计方向，交付可编辑源稿与不同尺寸、颜色的用稿。",
      en: "Turn a brand position into marks, colors and type. Compare directions in context and deliver editable sources and practical variants.",
    },
    workflow: brandWorkflow,
    composition: {
      instructions: {
        "zh-CN":
          "从品牌要传达的特点和真实用途出发。单项评审直接给判断，接手时先看原稿并保留旧版。方向数量按委托来定。多方向要在图形构造、情绪或使用重点上有实质差异。彩色、单色和小尺寸可独立打开；小尺寸可沿用原稿，也可按可读性需要做简化版。把各自的标志源图放在同一物料、同一位置和等大框内，给出清楚的对照稿。提供可编辑 SVG 及简短的颜色、字体和使用指南，说明字体替代、深浅背景和印刷条件。先在浏览器实际看对照稿，再核验源文件与用稿。实物颜色和工艺可待打样，效果稿注明模拟。视觉设计专家处理辨识和视觉系统，方向仍不明确时可邀创意策划，独立复核时可邀验收专家。",
        en: "Start from the qualities the brand must convey and where it is used. Answer focused reviews directly, and inspect and preserve an existing identity when revising it. Use the number of directions requested, with genuinely different shapes or design intent. Supply independently openable color, single-ink and compact marks. Reuse the original or simplify it where size calls for it. Set the original marks against the same material, placement and display box. Deliver editable SVGs and a brief guide covering color roles, type and fallback, backgrounds, and production requirements. Open the comparison in a browser and check the sources. Label mockups and identify any physical proof still needed. Use the visual design expert for recognition and identity, creative planning to explore direction, and verification for an independent check when needed.",
      },
      skills: [{ id: "brand-mark-design" }, { id: "visual-design" }],
      experts: [{ id: "visual-design" }],
    },
    exampleTask: {
      "zh-CN":
        "给虚构的「晨角面包房」做两套品牌视觉。小店开在住宅区转角，主要卖早晨出炉的手作面包，希望看起来亲切，也能在街对面认出来。想比较两个图形和气质都不同的方向。请把两套标志放在同一款牛皮纸袋的同一位置，另外给单色版和 24 像素的小图标。交付可编辑的 SVG、配色与字体说明，以及我能直接打开的对照稿。纸袋按效果模拟处理，说明最终印刷要再核对什么。",
      en: "Develop two distinct brand directions for Morning Corner, a fictional neighborhood bakery selling handmade morning bread. It should feel welcoming and be recognizable across the street. Compare both original marks on the same kraft paper bag at the same location. Include one-ink versions, a 24-pixel icon for each direction, editable SVGs, a color and type guide, and an openable comparison. Label the bag as a mockup and identify what to check in a production proof.",
    },
    materials: {
      "zh-CN":
        "一句品牌定位和一种主要用途即可开始。可带入旧标志、规范、实物尺寸或视觉参考。",
      en: "Start with the brand position and a primary use. Bring existing marks, guidelines, material dimensions or references when available.",
    },
    deliverables: {
      "zh-CN": "可编辑标志、颜色与字体指南、物料对照和核验记录",
      en: "Editable marks, color and type guide, material comparison, and verification record",
    },
  },
  {
    id: "presentation-design",
    category: "design",
    icon: "monitor",
    title: { "zh-CN": "演示文稿制作", en: "Presentation design" },
    description: {
      "zh-CN":
        "从报告、数据或现有演示稿出发，按听众和时长组织汇报，交付可编辑的文稿、讲述提示和放映预览。",
      en: "Turn a report, dataset or existing slides into a talk for its audience and time slot. Deliver an editable deck, speaker notes and a viewing copy.",
    },
    workflow: presentationWorkflow,
    sampleMaterials: presentationSamples,
    composition: {
      instructions: {
        "zh-CN":
          "先弄清听众需要理解或决定什么。单页评审直接给判断，接手已有演示时保留原件并延续用户指定的母版、比例和品牌。整套汇报按演讲时长分配论点，每页清楚表达一个重点。预算分项、比例、单位和图表值从材料重算，给出出处及适用范围。正文用可编辑文本和表格，有数据源时图表保留内嵌工作表。演讲者备注给开场、解释和转场提示，也保留核对出处。完成后用实际放映图逐页核对中文、字号、换行、遮挡、图表及页序。用副本试改有代表性的文字和图表值。独立阅读稿可按委托减少演讲者备注。文档专家处理叙事与证据，必要时请视觉设计专家独立核对版式。",
        en: "Clarify what the audience needs to understand or decide. Answer focused slide reviews directly. Preserve an existing original and honor requested masters, size and branding on revisions. Give each slide a clear point and allot speaking time accordingly. Reconcile budgets, ratios, units and chart figures against the originals, with source locations and coverage. Use editable text and tables and keep embedded data for charts when available. Speaker notes give cues and source locations. Inspect each rendered slide for glyphs, type size, line breaks, overlap, charts and sequence. Try representative text and chart edits on copies. A standalone reading deck may need fewer notes. Use the documentation expert for narrative and evidence, with visual design for independent layout review when useful.",
      },
      skills: [{ id: "presentation-design" }, { id: "data-validation" }],
      experts: [{ id: "documentation" }, { id: "visual-design" }],
    },
    exampleTask: {
      "zh-CN":
        "用这三份虚构材料给园区运营例会做一套十分钟的中文汇报。交代接驳车一期试点跑得怎么样、哪个时段容量不足，并给出是否扩大试点的建议。把工作日客流做成可编辑的图表，最后一页用可编辑数字讲清预算上限、人手和复盘条件。每一页都写讲述提示，关键数字注明原表出处。交付 PPTX 和放映预览，逐页检查，并在副本中试改一个预算数字和一组图表数据后重开核对。",
      en: "Use the three fictional inputs to make a ten-minute operations briefing in English. Explain the first shuttle pilot, when capacity is tight, and whether to extend it. Use an editable weekday ridership chart and close with the spending ceiling, staffing and review conditions in editable text or a table. Give every slide speaker cues and cite the original figures. Deliver a PPTX and viewing copy, inspect each slide, and reopen copies after editing a budget figure and chart data.",
    },
    materials: {
      "zh-CN": "演讲主题、听众与时长、数据或参考资料",
      en: "Topic, audience, speaking time, data or reference material",
    },
    deliverables: {
      "zh-CN": "可编辑的 PPTX、放映预览、演讲者备注与逐页核验记录",
      en: "Editable PPTX, viewing copy, speaker notes and slide checks",
    },
  },
  {
    id: "product-documentation",
    category: "content",
    icon: "book",
    title: { "zh-CN": "产品使用手册", en: "Product guides" },
    description: {
      "zh-CN":
        "把真实操作写成能照做的图文手册。按读者任务逐步复走，更新时找出需要改写和重截的步骤。",
      en: "Write illustrated guides readers can follow. Test the steps and pinpoint instructions and screenshots that change between versions.",
    },
    workflow: manualWorkflow,
    composition: {
      instructions: {
        "zh-CN":
          "先确定读者想完成什么、产品入口和实际前提。单项文案或已有手册评审直接处理。按委托选择新写、复走或更新。用实际控件名称写步骤，每一步给动作、可见反馈和聚焦截图。用户提供公开网址时直接打开，在可安全操作的范围实走。会提交真实业务数据的场景使用测试环境。录屏、截图或产品文档可用于起草，尚未复走的路径和角色权限记录为待核对。更新时保留旧稿，确认受影响的步骤和配图。文档专家处理读者任务和术语，需要独立复走时可请验收专家。",
        en: "Identify the reader's task, the product entry and real prerequisites. Handle focused copy or guide reviews directly. Scope writing, walkthrough, or revision as requested. Use the actual labels, an observable outcome and a focused picture per step. Open the user's public URL and exercise the available safe path. Use a test build for actions that would submit production data. Recordings, screenshots or product documents support drafting; identify unverified paths and permissions. Preserve previous guides on updates and locate affected steps and pictures. Use documentation for vocabulary and reader tasks, with verification for an independent walkthrough when needed.",
      },
      skills: [{ id: "technical-writing" }],
      experts: [{ id: "documentation" }, { id: "verification" }],
    },
    exampleTask: {
      "zh-CN": `给第一次用这个 PDF 阅读器的同事写一份中文图文指南。\n\n${manualExampleUrl}\n\n请用页面自带的文档实际走一遍，教他们怎么查关键词、切换到下一条匹配结果、按页码跳转，配上关键步骤的截图。`,
      en: `Write a quick illustrated guide for a colleague using this PDF reader for the first time.\n\n${manualExampleUrl}\n\nUse the document that opens in the viewer. Show how to search for a word, move to the next match, and jump to a page by number, with screenshots of the key steps.`,
    },
    materials: {
      "zh-CN": "可访问的产品网址、可操作的测试页，或产品文档、录屏和截图",
      en: "An accessible product URL, a test page, or product documents, recordings and screenshots",
    },
    deliverables: {
      "zh-CN": "分步图文手册、实际反馈、待核对路径和版本变更记录",
      en: "Illustrated guide, observed feedback, unverified paths and version changes",
    },
  },
  {
    id: "campaign-content",
    category: "content",
    icon: "compose",
    title: { "zh-CN": "营销活动文案", en: "Campaign copywriting" },
    description: {
      "zh-CN":
        "把一份活动简报写成各渠道的待发布稿和排期。活动信息变更时，更新相关稿件。",
      en: "Turn one brief into channel-ready drafts and a schedule. Update the affected copy when plans change.",
    },
    workflow: campaignWorkflow,
    composition: {
      instructions: {
        "zh-CN":
          "先理清活动信息、受众和读者下一步。按任务只做一份稿件、整套活动文案或更新已有稿件。查到原材料再确认时间、地点、费用、名额、报名方式和提醒；有争议或没查到的信息单列。报名页说明决策所需信息，提醒邮件写给已报名的人，社交帖突出一个有依据的理由和行动。需排期时，按稿件登记计划发布时间和动作。完整交付用可编辑的 Word 和排期表。改期只调整有影响的稿件与排期，保留旧稿。单项改写由 SelfMe 直接处理；需要比较活动主张时请创意策划专家提出有差异的选项。",
        en: "Establish the campaign facts, audience and desired action. Handle a single draft, a full campaign or revisions as requested. Verify dates, location, price, capacity, signup and reminders against the source. Flag unknowns and contradictions. Give prospective participants decision-making details on the signup page, useful logistics in the reminder, and one concrete reason and action in social copy. Link each publication action to its draft. Deliver editable Word copy and the requested schedule. Preserve previous versions and change affected drafts and timing. Handle focused edits directly. Bring in creative planning when distinct campaign approaches would help.",
      },
      skills: [{ id: "product-writing" }, { id: "office-documents" }],
      experts: [{ id: "creative-planning" }],
    },
    sampleMaterials: campaignSamples,
    exampleTask: {
      "zh-CN":
        "我们有一场周末陶艺体验课。请按简报写一份报名页、一封发给已报名学员的提醒邮件和一条社交帖，再排一下这三份稿件什么时候用。对新手说清能做什么，邮件记得提醒自带围裙。稿件和排期给我可编辑文件，方便我确认。",
      en: "We have a weekend pottery class coming up. Use the brief to prepare a signup page, a reminder email for registered participants, a social post and a three-item rollout schedule. Show beginners what they can make and remind participants to bring an apron. Send editable drafts and the schedule for review.",
    },
    materials: {
      "zh-CN": "用户消息或活动简报、已有稿件、受众与语气要求",
      en: "User notes or a brief, existing drafts, audience and tone requirements",
    },
    deliverables: {
      "zh-CN": "可编辑的渠道稿件、发布排期及改版记录",
      en: "Editable channel drafts, a publication plan and a revision record",
    },
  },
  {
    id: "customer-research",
    category: "analysis",
    icon: "messages",
    title: { "zh-CN": "用户访谈分析", en: "User interview analysis" },
    description: {
      "zh-CN":
        "从多份访谈归纳主题，查原话、区分人数和引文段数，并保留不同经历。",
      en: "Find recurring themes, check quotes and participant counts, and retain contrasting experiences.",
    },
    workflow: interviewWorkflow,
    composition: {
      instructions: {
        "zh-CN":
          "先看研究问题和访谈材料，从实际经历、动作和原话归纳主题。记录支持主题的材料，也主动查找不同经历。按实际材料区分受访者与访谈场次；同一人重复提到同一件事，保留有用的不同原话，人数只计一次。原话和推断分开，样本限制说具体。对外材料使用匿名编号并遮盖可识别信息。仅在用户要求且有必要时补查公开背景，访谈原话和受访者信息留在本次委托范围内。材料出处难梳理时请资料整理专家相助；需要独立判断主题和偏差时请调研专家。",
        en: "Start with the research question and the actual experiences, actions and language in the transcripts. Look for both supporting and contrasting experiences. Use the supplied material to distinguish people from interview sessions. Keep useful separate passages from one person while counting that person once per theme and stance. Separate quotes from interpretation. Explain sample limitations, use anonymous participant codes and mask identifying details. Consult public research only when requested and useful, keeping transcript text and identities within the authorized scope. Ask the materials or research expert to help when linking sources or independently evaluating themes would help.",
      },
      skills: [{ id: "source-research" }, { id: "data-validation" }],
      experts: [{ id: "materials" }, { id: "research" }],
    },
    sampleMaterials: interviewSamples,
    exampleTask: {
      "zh-CN":
        "我们想改进城市漫步活动的报名页。请从这八份访谈里找出第一次参加的人在付款前为什么会犹豫。把支持每个主题和与它不一致的原话都留下，我要能回到访谈里核对。同一个人几次提起同一件事，相关原话可以都留，人数只算一位。最后告诉我下一轮值得问什么。",
      en: "We want to improve signup for a city walking tour. Use these eight interview records to find out why first-time participants hesitate before paying. Keep traceable quotes for each theme, including experiences that differ from the main pattern. Keep relevant repeated passages from one person and count the person once. Suggest questions for the next round.",
    },
    materials: {
      "zh-CN": "访谈提纲、文本或 Word 访谈记录、已有受访者编号和分组。",
      en: "Interview guide, text or Word transcripts, and any existing participant codes and groups.",
    },
    deliverables: {
      "zh-CN": "可回查原话的主题报告、去重人数、不同经历和下一轮访谈问题",
      en: "A report with traceable quotes, deduplicated participant counts, contrasting experiences and follow-up questions",
    },
  },
  {
    id: "business-performance",
    category: "analysis",
    icon: "sliders",
    title: { "zh-CN": "经营数据分析", en: "Business performance analysis" },
    description: {
      "zh-CN": "对照两期销售、退货和成本，解释毛利变化，关键数字能回到原表。",
      en: "Reconcile sales, returns and costs across two periods, with source links for the numbers behind gross profit.",
    },
    workflow: businessWorkflow,
    sampleMaterials: businessSamples,
    composition: {
      instructions: {
        "zh-CN":
          "先按用户问题确定对照期间、币种、含税口径和明细范围。询问某个数字时直接查原表。完整分析时从实际销售、退货和成本结转明细复算毛利，区分销量、实际售价、单位成本、只出现在一期的商品和剩余差额。注明实际售价包含哪些折扣与退款，进货总额不能当作已售商品成本。没有明确的范围或进价时指出缺哪条数据。结论从核对结果取值并保留原表的行和字段。收到修正时在同一次分析中复算并保留上一版。复杂口径可请数据分析专家，确有独立复算价值时再请验收专家。",
        en: "Establish the comparison period, currency, tax basis and source scope from the request. Answer a focused lookup from the original records. For a complete analysis, recalculate gross profit from sales, returns and recognized unit costs, separating volume, realized price, costs, one-period products and any remainder. State how discounts and refunds are treated. A procurement total does not establish the cost of goods sold. Identify missing scope or cost data. Use verified figures and keep the original row and field positions. Recalculate corrections in the same analysis and retain the prior version. Consult the data analyst when definitions are complex and use independent verification when it adds value.",
      },
      skills: [{ id: "spreadsheet-analysis" }, { id: "data-validation" }],
      experts: [{ id: "analysis" }, { id: "verification" }],
    },
    exampleTask: {
      "zh-CN":
        "帮我看看栖野门店 2026 年 9 月为什么销售额涨了、毛利反而降了。对比 8 月，用附件里的不含税销售额、退款和单位成本。请拆出销量、售价和成本各影响多少，给我能回查原表的报告和能编辑的对账表。",
      en: "Why did Qiye stores sell more in September 2026 but earn less gross profit? Compare against August using the attached pre-tax sales, refunds and unit costs. Show the volume, price and cost impacts in a source-linked report and editable workbook.",
    },
    materials: {
      "zh-CN":
        "两期的销售、退货和已售商品单位成本明细，支持 Excel、CSV 和 TSV。注明月份、币种与计算口径。",
      en: "Sales, returns and recognized unit costs for two periods in XLSX, CSV or TSV, with the months, currency and reporting basis.",
    },
    deliverables: {
      "zh-CN":
        "可查原表的毛利变化报告、带公式的 Excel 对账表、修正后的变化记录。",
      en: "A source-linked gross-profit report, an Excel reconciliation with live formulas, and a record of changes after correction.",
    },
  },
  {
    id: "competitive-research",
    category: "analysis",
    icon: "layers",
    title: { "zh-CN": "竞品研究", en: "Competitive research" },
    workflow: comparisonWorkflow,
    composition: {
      skills: [{ id: "source-research" }, { id: "comparison-research" }],
      experts: [{ id: "research" }, { id: "evaluation" }],
      instructions: {
        "zh-CN":
          "立项时从目标用户、要完成的工作和他们手里的做法出发。用行业和用户常用的词主动找直接竞品、单点工具和人工组合，说明选择这些对象的理由。按同一场景比较各家服务谁、覆盖哪些环节、有哪些限制和采用成本。地区未定时说明本次假设。给出值得验证的第一版切口、先用现成方案或暂缓投入的建议，附决定该建议的原文。厂商有无某功能只能说明已查到的供给。需求、使用频率、切换意愿和价格接受度按实际用户证据判断，证据不足时给出具体访谈或试用办法。改进已有产品时用同一起点和角色比较关键操作，有条件就实试。选型时对齐地区、币种、周期、用户与收费席位、权限及导出范围，区分估算和已确认金额。单查规则直接答。给差异附原文、适用条件和日期，区分公开说明、实际观察、推断与待确认。SelfMe 主办，来源冲突请调研专家复查，取舍困难可请方案评估专家参与。新条件进入同一份对照，只重新核实受影响的发现。",
        en: "For a product idea, start with the audience, the work they need to do and how they handle it today. Search in the language of that work for direct competitors, specialist tools and manual workarounds. Explain the shortlist. Compare intended users, workflow coverage, limitations and adoption costs for the same use case. State a market assumption if needed. Recommend a first version to test, a suitable existing solution or deferring investment. Link the source passages that led to the decision. Vendor claims establish what is offered. Demand, frequency, switching and willingness to pay require user evidence. Propose a specific interview or trial where evidence is missing. For experience research try the same task from the same starting point and role when possible. For purchasing align region, currency, periods, users, billable seats, access and export scope. Separate estimates from confirmed amounts. Answer one-off factual questions directly. Link originals with applicable conditions and dates. Distinguish published features, observation, inference and gaps. SelfMe leads. Use the research expert for conflicting sources and the evaluation expert for difficult trade-offs as needed. Update the same comparison when conditions change and recheck the affected findings.",
      },
    },
    description: {
      "zh-CN":
        "立项前查直接竞品和用户的替代做法，判断值得做什么、先验证什么。也能对照具体体验或选产品。",
      en: "Before starting a product, study competitors and workarounds to decide what to build and test first. Also compare experiences or choose a product.",
    },
    exampleTask: {
      "zh-CN":
        "我想给两到五人的摄影工作室做一款工具，把客户咨询、报价、预约、收定金和交付照片串起来。还没立项，先看看北美有哪些直接竞品，以及工作室用聊天、日历和表格能做到哪一步。请用公开原文比较各方案服务谁、覆盖哪些环节、切换成本怎样。这事值得做吗？第一版从哪一段切入？哪些判断要找真实用户验证？",
      en: "I’m considering a tool for photography studios of two to five people, from inquiries and quotes through booking, deposits and photo delivery. Before committing, find direct competitors in North America and compare with using chat, calendars and spreadsheets. Use original public sources to check who each option serves, which steps it covers and what switching would involve. Is the idea worth pursuing? Where should the first release start, and what should I validate with actual studios?",
    },
    materials: {
      "zh-CN":
        "一句产品想法或想解决的问题即可开始。可补充目标用户、地区、已有做法、竞品名称或试用记录。",
      en: "Start with an idea or problem. Add the audience, market, current practice, competitor names or trial notes when available.",
    },
    deliverables: {
      "zh-CN":
        "竞品与替代方案对照、原文依据、立项或改进建议，以及下一步要验证的问题。",
      en: "A comparison of competitors and alternatives, original sources, a launch or improvement recommendation, and what to validate next.",
    },
  },
  {
    id: "job-application",
    category: "personal",
    icon: "experts",
    title: { "zh-CN": "求职准备", en: "Job application prep" },
    workflow: jobWorkflow,
    description: {
      "zh-CN": "对照目标岗位筛选真实经历，调整简历并准备面试时能讲清楚的案例。",
      en: "Match your experience to a role, tailor your résumé, and prepare examples for the interview.",
    },
    exampleTask: {
      "zh-CN":
        "我准备应聘附件里的客户成功专员。请把岗位要求与新客户上线、续约准备两段经历对应起来，做两条可回查原文的简历要点，再准备一条面试案例。给我可编辑的 Word。续约金额还没有核实，留给我确认，先把我已经做过的工作写清楚。",
      en: "I’m applying for the customer success role in the attachment. Match the requirements to my onboarding and renewal preparation, write two résumé bullets I can trace back to the originals, and prepare one interview example in editable Word. I still need to confirm the renewal amount. Write what I actually did.",
    },
    sampleMaterials: jobSamples,
    materials: {
      "zh-CN":
        "职位描述、现有简历、项目经历。从岗位原文核对当前职责及资格；投递者的能力和经历以本人材料为据。查询公司背景只用公司和岗位公开信息。",
      en: "Job description, current résumé, past projects. Check current duties and qualifications against the original vacancy. Ground personal experience in the applicant’s materials and use only public company and role details for external research.",
    },
    deliverables: {
      "zh-CN":
        "按需交付可编辑的简历要点、求职信或面试案例，附岗位与经历核对和待本人确认事项。",
      en: "Editable résumé bullets, a cover letter, or interview examples as requested, with evidence and applicant confirmation items.",
    },
    composition: {
      skills: [{ id: "requirements-clarify" }, { id: "office-documents" }],
      experts: [{ id: "materials" }, { id: "documentation" }],
      instructions: {
        "zh-CN":
          "按岗位原文和本人经历确定本次要准备的材料。先选择与岗位有关、有明确原话支持的行动及结果，沿用真实职责和协作范围。有材料分散或矛盾时请资料整理专家核对，成稿表达需要复核时可请文档专家。简历用清楚的行动和结果，面试案例按背景、行动、结果组织，求职信仅在需要时准备。金额、签约结果和个人贡献有缺口时列为待本人确认，有出处的定性经历可继续使用。把个人经历和联系方式留在本地材料与当前对话。投递由用户决定。",
        en: "Start from the vacancy and the applicant’s experience. Select relevant actions and outcomes with source passages, keeping the actual responsibility and scope. Ask the materials expert about conflicting evidence and the documentation expert when the draft needs an independent edit. Use clear actions and outcomes in résumé bullets, structure interview cases around situation, actions and outcomes, and prepare a letter when requested. Leave unverified figures, renewals and personal attribution for the applicant to confirm. Use supported qualitative evidence in the meantime. Keep personal details in local materials and the current conversation. The applicant decides when to submit.",
      },
    },
  },
  {
    id: "travel-planning",
    category: "personal",
    icon: "compass",
    title: { "zh-CN": "旅行规划", en: "Trip planning" },
    workflow: travelWorkflow,
    sampleMaterials: travelSamples,
    composition: {
      skills: [{ id: "source-research" }, { id: "data-validation" }],
      experts: [],
      instructions: {
        "zh-CN":
          "从一句想法、已有预订或现成行程都可以开始。单问一个地点或开放时间就直接答。目的地未定先比较一两个方向。编排行程时保留已订安排和用户在意的节奏，按当地时间核对转场、入场与返程，把费用分为已付、已确认待付和估算。动态事实写明来源和查证日期，余票或服务变化未查实时结果就留待确认。调整已有行程时先读上次通过核对的版本，只重排受影响的时段。遇到确实需要用户取舍的问题才打断。SelfMe 主办；来源冲突时可请已引入的调研专家独立查证。试用样例才采用样例资料。核对完成后，用交付记录里的「查看行程」交付，回复中说清需要留意和要做的事。用户想另存文档、做分享网页或地图时，再按所选形式制作。实际购买和退改由用户决定。即使没有附件，也按所给目的地和日期查场馆官网或运营方公告。区分日常规则、出行日例外、实时余票与交通估算。把原文链接和查阅日期放在受影响的安排旁。只查会改变本次安排或费用判断的事实，查到可靠依据就继续排程。未指定餐饮和消费项目时列为未计入，交通留出估算余量。未来临时公告尚未发布时，标明出发前复核。搜索只用公开地名，查询中省去订单号和旅客信息。",
        en: "Start with an idea, reservations or a partly planned trip. Answer a single factual question directly. If the destination is open, compare one or two options. Respect bookings and the traveler’s pace. Check connections, admission and departure in local time. Separate paid, confirmed unpaid and estimated costs. Date dynamic sources and flag unconfirmed availability. For revisions, read the last accepted plan and change the affected window only. Ask for a decision only at a real trade-off. SelfMe leads; an invited research expert can cross-check conflicting sources. Use sample facts only for the sample. Once checked, deliver via View itinerary in the workflow receipt and summarize the decisions and next actions in chat. Create a separate file, shareable web page or map when the traveler requests it. Purchases and reservation changes remain the traveler’s decision. With or without attachments, check venue and operator originals for the destination and dates. Separate normal rules, date-specific exceptions, live availability and travel estimates. Link the original and date beside the affected plan. Research facts that change this itinerary or its budget and move on once the evidence is sufficient. Treat unspecified meals and purchases as unpriced, allow an estimated transit margin, and flag unpublished future exceptions for a pre-trip check. Use public place names in searches and omit booking references and passenger information.",
      },
    },
    description: {
      "zh-CN":
        "从想法或已有预订排出走得通的行程。遇到闭馆、晚点或改期，只调整受影响的安排。",
      en: "Turn an idea or existing bookings into a workable itinerary. Adapt the affected plans when a venue closes or travel changes.",
    },
    exampleTask: {
      "zh-CN":
        "我带父母去杭州玩三天，住宿确认单和返程票在附件里。想沿西湖慢慢走，第二天去浙江省博物馆孤山馆区，下午都留两小时回酒店休息。帮我查查能不能这样排、还要付多少钱，回程提前半小时到站。",
      en: "I'm spending three days in Hangzhou with my parents. Our hotel confirmation and return tickets are attached. We'd like a walk by West Lake, the Gushan branch of Zhejiang Provincial Museum on day two, and two hours back at the hotel each afternoon. Check whether it works, what we still owe, and leave half an hour at the station before the train.",
    },
    materials: {
      "zh-CN": "出行想法、已订安排或半份行程都可起步，按需补日期、预算和偏好。",
      en: "Start with an idea, reservations or an unfinished itinerary. Add dates, budget and preferences as needed.",
    },
    deliverables: {
      "zh-CN": "逐日行程、交通余量、分类费用与待预订事项；调整后附变化说明。",
      en: "Daily itinerary, connection margins, itemized costs, booking tasks and a summary of revisions.",
    },
  },
  {
    id: "study-planning",
    category: "personal",
    icon: "clock",
    title: { "zh-CN": "学习备考", en: "Study planning" },
    workflow: studyWorkflow,
    description: {
      "zh-CN":
        "把薄弱知识点、练习和复测排进可用时间，做完后按结果调整后续计划。",
      en: "Fit priority topics, practice, and retests into your available time, then adapt the plan from your results.",
    },
    exampleTask: {
      "zh-CN":
        "统计学考试还有四周，我每晚最多能学 40 分钟。看看这份错题本，帮我安排每天复习什么，练习题的答案让我做完再点开。第一周结束时想先复测一下条件概率。",
      en: "My statistics exam is in four weeks, and I have up to 40 minutes each evening. Use the attached error log to plan what to study each day. Let me reveal the solutions after I try. I'd like to retest conditional probability at the end of week one.",
    },
    sampleMaterials: studySamples,
    materials: {
      "zh-CN":
        "考试或学习目标、每天可用时间、错题记录或大纲。复测后可直接在原对话补充实际作答。需要核实官方考试要求时，以对应地区和考季的主办方公告为准。",
      en: "Study goal, daily availability, missed questions, or a syllabus. Share retest answers in the same conversation. When official exam requirements matter, check the organizer’s notice for the relevant region and sitting.",
    },
    deliverables: {
      "zh-CN":
        "每日安排、分主题练习与题解。收到复测结果后，可查看补练安排和调整前的计划。",
      en: "A daily plan, exercises by topic, and their solutions. After a retest, view follow-up practice and the prior plan.",
    },
    composition: {
      skills: [{ id: "requirements-clarify" }, { id: "data-validation" }],
      experts: [{ id: "materials" }],
      instructions: {
        "zh-CN":
          "先明确目标、可用时间和已有错题。按实际错因选出薄弱点，安排分散复习、练习和复测。资料来源冲突时可请资料整理专家协助。题解保留计算过程或参考答案出处，开放题标明需要人工核对。收到实际作答后在原计划上接续，保留已过时段和旧版计划。学习记录只在当前授权范围内使用。",
        en: "Establish the goal, available time, and actual mistakes. Use those mistakes to schedule spaced review, practice, and retests. Ask the materials expert about conflicting sources when needed. Show the calculation or supplied answer source and mark open-ended tasks for review. Continue the existing plan when the learner shares a real answer. Preserve elapsed sessions and the prior version. Use study records within the current authorized scope.",
      },
    },
  },
] as const satisfies readonly BuiltinWorkbenchDefinition[];
