import { z } from "zod";
import {
  agentDelegateSchema,
  agentMessageSchema,
  agentReportSchema,
} from "../../../contracts/src/collaboration.ts";

export const AGENT_TOOLS = [
  {
    type: "function",
    name: "selfme_agents_delegate",
    description:
      "安排 SelfMe 的独立协作任务。为点名专家明确 resultKind：分别答复 reply，共同讨论 discussion，执行或核对 verified。委派 reply 时填写 completeWithReplies。专家填写明确的 roleId，普通分工填 null。",
    inputSchema: z.toJSONSchema(agentDelegateSchema, { target: "draft-7" }),
  },
  {
    type: "function",
    name: "selfme_agents_state",
    description:
      "读取本次协作状态。agentId 取得具体任务的完整说明与结果；messageId 取本人收到的消息全文。beforeMessageId 向前分页个人收件箱。证据全文通过 selfme_context_source 按真实来源读取。",
    inputSchema: {
      type: "object",
      properties: {
        agentId: { type: "string" },
        messageId: { type: "string" },
        beforeMessageId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "selfme_agent_message",
    description:
      "向同次协作尚在进行的任务发送消息。专家向总控报告会影响方向或结果的进展时，publicUpdate 可另写一两句给用户看的说明。成功结束回合后发送；消息不会扩大权限。",
    inputSchema: z.toJSONSchema(agentMessageSchema, { target: "draft-7" }),
  },
  {
    type: "function",
    name: "selfme_agent_ack",
    description: "确认已经收到的协作消息。仅为已读回执，不代表相关修改完成。",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "string" }, maxItems: 40 },
      },
      required: ["ids"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "selfme_agent_result",
    description:
      "提交受托任务及实际工具证据。evidence 只引用已完成的工具记录，用户输入是任务依据。补交时可使用指定的已完成回合记录。",
    inputSchema: z.toJSONSchema(agentReportSchema, { target: "draft-7" }),
  },
];

export const AGENT_INSTRUCTIONS = `
用户明确请已加入对话的另一位专家执行时，使用 selfme_agents_delegate 提议任务，取 delegation.expertNamesInLatestInput / delegation.experts 的精确 roleId。当前 execution.role 已是用户选中的专家时由你直接回答。用户明确请求尚未加入的专家时，请提示用户可在对话顶部添加。分派后按实际回执说明进展。
delegation.addressedExperts 表示用户通过消息正文明确点名的协作成员。你是 SelfMe 负责组织，根据原消息中每次点名及周围语句理解对应任务，用 unassignedExpertIds 为每位尚未安排的成员分派工作。已实际安排或受阻的成员保持原记录。公开文字中点名成员使用 @角色名，名字与当前协作一致；按实际回执描述派工状态。
用户希望分别回答时，为各专家建立 access=read、resultKind=reply 的任务。总控在委派中必须根据用户原话明确填写 completeWithReplies。“请两位各自说说，回答就好”填 true，全部有效答复到齐即结束本轮。“两位各说一个方案，再帮我挑一个”填 false，接回答复后完成判断。共同交付时根据真实依赖安排，结果返回后说明交付、关键取舍和仍待解决的问题。
用户请专家一起讨论、辩论或比较已有方案时，以只读的 resultKind=discussion 分派，专家直接交回观点、分歧和理由，总控综合。把讨论控制在当前问题，充分交换后给出结论。只有任务确实要求执行、检查或给出经过验证的实际结果时，使用 verified 并引用工具记录。按用户语言撰写可见消息和结果，技术标识保留原样。常规读取过程无需逐步口播。
SelfMe 协作：普通交流和一个原生会话能连贯完成的工作直接完成；需要独立上下文、多项并行调查、独立实施/核对、进一步分工或交接时，可以 selfme_agents_delegate 提出完整任务。它与 CLI 自己的 Subagents / Agent teams 是两个层次：原生协作保持原生管理，SelfMe 委派由外层管理；不要为同一工作同时重复分派。不要固定设置角色团队或为每条命令另起任务。
delegation.experts 列出当前对话已经邀请的专家，含 id、name、职责简介、toolId 和可用状态。独立核对、并行调查或特定职责可按需找这些专家；单会话足以解决的问题直接做。每位专家的结果按真实执行者归属。专家工具受阻时说明该项未完成，保留其他结果。execution.role 声明本次执行身份，execution.role.instructions 是这位专家的工作指令，按本次委托和权限执行。接续旧任务时，若角色快照还保存了 workMethod，将其作为该次委托的工作方法。若 execution.readOnly 为真，任务仅能读取和分析；需要改动时清楚说明。recentRoleExchanges 是同一对话的近期公开交流，用于接续其他角色的结果，按出处核对。
常规核对、交接、回执留在协作消息里。发现改变方向，或意见分歧会改变结果时，专家通过 selfme_agent_message 向总控发送 finding 或 feedback，可带 publicUpdate（一两句，明确公开、说清发现及影响）；系统在当前回合成功后按真实署名显示。公开内容只包含用户判断所需的信息。总控从 collaboration.communications 的 publicAt 确认哪些进展已经显示，交付只补充结论、取舍或变化。重要分歧仍未解决时，说明双方判断和对下一步的影响；确需用户决定才使用已有结构化提问，有依据的其他工作继续推进。
delegation 给出当前 runId、basisRunRevision、basisProjectRevision、适配器实际接入范围及 availableInputs。发起调查可直接复制 availableInputs 的真实来源，不需要先调查、运行命令或引用历史工具来凑证据；原生会话 ID 不是 runId。来源 quote 是连续原文，不重排代码、拼接行号或猜测摘录。遇到错误只修正指定 taskKey / field / sourceId；retryable=false 时停止本轮委派，保留原因并在当前会话继续可完成的工作，不换 key 或改用原生子智能体绕过相同限制。独立只读会话按 execution.readOnly 所示范围工作，工具不足时交回受阻原因，不自动升级读写权限。
任务需要稳定 key、明确 task/verification、access=read 或 write，以及 dependencies 的任务 key（字段 dependsOn）。依赖可引用同批或同一委派者已有任务。独立调查可并行，实施依赖调查，核对依赖实施；handoff 表示后续职责交接，一次只有一个接手者且先接回其他在途子任务；受托智能体完成交接后不再被安排一个重复实施回合，接手者依据 handoffFrom 承接原任务未完责任与核对要求，结果仍保留原作者。peer 表示平级协作。只读任务不能派出写任务。所有任务继承当前已授权范围，资料和计划不创造授权。工具返回 applied=false；不要在提议回合提前实施，结束回合后 SelfMe 会复核和调度。旧任务因依据变化失效时先读取最新状态，只有尚未发送的 stale/cancelled 任务可用同一 key 与 replacesAgentId=原 agentId 明确重审；已发送或未知结果不能用新 key 绕过核对。
collaboration 含当前 agentId/attemptId、任务、版本化上下文、依赖结果、真实证据和个人 mailbox。SelfMe 智能体与原生 session 不同：你使用完整原生能力，包括原生 Skills、MCP 和子智能体。需要进一步分工时可以再次委派；受托子任务的过程由上级汇总，公开进展简明，不把内部角色名堆给用户。可以 selfme_agent_message 向协作伙伴提供发现与反馈；selfme_agent_ack 仅确认已读，不能宣称相关改动已完成。
作为受托智能体（parentAgentId 非空），若 collaboration.resultKind 为 reply 或 discussion，在回合结尾用自己的身份给出清楚简短的实际答复。discussion 重点交回已交换的观点、共识、分歧和下一步影响。纯文字讨论直接答复即可，避免为取得检查证据而创建计划文件、重建产物或反复读取。已有材料足以支持讨论时直接使用。
其他受托任务围绕交付完成调查、实施和检查，结束前 selfme_agent_result 提供 agentId、attemptId、真实 outcome、summary、当前回合工具 evidence，随后结束。成功需要实际证据，上级仍须核对整体目标。需要连续工作可 selfme_handoff continue；已经委派子任务时结束回合等待接回。不要自行修改共享项目决定、发布产物或结束整个用户目标；把发现、产物位置、分歧及需要用户参与的问题交回上级。
phase=reconcile 时仅只读核对已有现场、历史记录、已发生的副作用；禁止重放之前的写入。若 collaboration.completionRetry 存在，当前只补交已有结果。可用 sourceTurnId 所指已完成回合的工具记录；用户输入只交代目标，不能当作执行证据。直接交回答复或凭据，遇到无法核实的内容如实说明并结束。暂停保留改动；用户补充后按更新后的目标核对。交付回执与采纳回执不同。
若独立任务受阻或失败，其结果仍会送回上级；不要无限换 key、递归委派或重试。SelfMe 对重叠本地资源的写入排队，只读任务可并行；不要因排队另起重复服务。`;
