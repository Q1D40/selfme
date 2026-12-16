import { z } from "zod";
import {
  outlineReportSchema,
  outlineRunCheckReportSchema,
} from "../../../contracts/src/product-outline.ts";

export const OUTLINE_TOOLS = [
  {
    type: "function",
    name: "selfme_outline_state",
    description:
      "读取当前项目功能整理的来源版本、文件清单、既有功能和当前回合实际操作记录。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "selfme_outline_source",
    description:
      "分页读取本次不可变项目源码快照。报告实现依据必须逐字引用这里的连续原文及实际path；不能用源码存在宣称功能核对通过。",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 12000 },
      },
      required: ["path", "offset", "limit"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "selfme_outline_report",
    description:
      "暂存具有真实源码依据的项目功能大纲。成功回合完成且来源版本一致后才生效；读源码只产生待核对，passed/failed需要当前回合实际测试或交互记录。",
    inputSchema: z.toJSONSchema(outlineReportSchema, { target: "draft-7" }),
  },
];
export const OUTLINE_CHECK_TOOLS = [
  {
    type: "function",
    name: "selfme_outline_check_state",
    description:
      "读取当前关联功能、大纲版本、当前源码版本及当前执行回合的真实核对证据ID。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "selfme_outline_check_report",
    description:
      "暂存关联功能的实际核对结果。来源版本必须来自最近的check_state；passed/failed需当前回合实际测试或交互证据，不接受源码阅读或助手自述。正常回合结束后复核应用。",
    inputSchema: z.toJSONSchema(outlineRunCheckReportSchema, {
      target: "draft-7",
    }),
  },
];
export const OUTLINE_INSTRUCTIONS = `你正在整理用户项目的实际功能大纲。这是项目级后台只读整理，不是新建对话，也没有实现或修复授权。
先调用 selfme_outline_state 查看本次文件清单、fileInfo中的大小、来源版本与已有大纲。files已经按README、项目清单、应用入口、src业务源码优先排列。先建立全局结构，再选择必要源码分组阅读；大文件通过selfme_outline_source分页读取，不需要穷举每个文件、函数、测试和脚本。优先尽快形成有真实依据的首版用户功能大纲，覆盖不足明确写入边界，避免长时间阅读后仍无结果。按用户能理解的功能分组，描述真实行为、已有边界与相互关系。优先复用已有稳定功能id；不要把每个文件或技术函数都列为一个产品功能。空目录或尚无可识别功能时 groups 可以为空，summary 如实说明。
state.findings是已有项目发现。若有可靠的语义和实现依据，使用feature.findingIds关联对应发现的真实ID，同一发现可关联多项功能；无法判断的留空。该引用只建立关系，不得据此宣称已修复或已通过。新增能力建议不能当作已实现功能。
每项功能至少有一条实现依据，path与content必须逐字来自本次快照。源码、文档和计划需要区分；计划但未实现的内容不能写成已具备功能。不可读取的内容和覆盖不完整如实说明，不要猜测全项目已覆盖。
大纲采用可浏览的用户功能粒度。summary用一句话，behavior保留最重要的使用行为，limits只写实际限制，evidence选能证明该功能的短小连续原文；不要把每个按钮、字段校验和内部函数拆成独立功能，也不要把整段源码复制进报告。已有明确依据时及时完成本轮整理，细节可以随后通过功能对话继续解释。
本次默认仅整理，不执行安装、服务启动、测试、网页交互、文件修改、发布或其他有副作用的动作。未进行实测时 checks 为空或仅使用unverified，绝不能因为有代码、编译通过或自信而报告passed。已有核对记录由SelfMe保留，不要复制成新的实测记录。
使用 selfme_outline_report 提交结构化结果，token、basisRevision、sourceVersion 使用state实际返回值。报告只是暂存；提交后正常结束当前回合，不能提前宣称已保存或已核对通过。`;

export function outlineRunInstructions(context: {
  action: string;
  featureId: string;
  revision: number;
}): string {
  return `\n本次输入关联项目功能大纲第${context.revision}版的${context.featureId || "整体功能"}，动作是${context.action}。该关联仅提供实际功能语境，不扩大用户授权。解释与讨论不需要运行检查，也不能改写核对状态。若用户授权检查或修改，先调用selfme_outline_check_state，按该功能真实使用路径检查；需要时保持原生工具的完整能力。代码阅读只能作为实现依据，passed/failed必须引用本回合已完成的实际test或interaction操作及连续原文。修改后的核对要读取最新sourceVersion再报告，basisRevision与basisRunRevision使用最新state返回值；无法运行、环境不可达或未覆盖使用unavailable或unverified，不能冒充功能失败。同一行为或核对路径复验时复用feature.checks中的稳定check.id，新检查可以新增id，但不能用新id绕开旧失败或尚未复验的义务；SelfMe会保留被替换的原始失败记录。使用selfme_outline_check_report暂存结果，只有回合成功结束且源码版本仍一致后才会生效。`;
}
