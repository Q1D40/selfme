import { z } from "zod";
import {
  actionProposalSchema,
  actionResultSchema,
} from "../../../contracts/src/action-loop.ts";

export const ACTION_TOOLS = [
  {
    type: "function",
    name: "selfme_action_propose",
    description:
      "在有意义的工作边界提出完整委派及核对方法。SelfMe 复核版本、出处与权限后安排执行。同一 key 返回已有记录；仅可确认未曾发送的过期或取消建议可在重新判断后提供 replacesActionId 重审，保留旧提案。",
    inputSchema: z.toJSONSchema(actionProposalSchema, { target: "draft-7" }),
  },
  {
    type: "function",
    name: "selfme_action_result",
    description:
      "为 outerAssignment 指定的实施、核对或恢复回合提交真实结果，关联本回合已完成的原生工具证据。报告不是确认完成，SelfMe 在回合成功结束后再复核采用。",
    inputSchema: z.toJSONSchema(actionResultSchema, { target: "draft-7" }),
  },
];

export const ACTION_INSTRUCTIONS = `\n外层委派：普通对话和能连贯完成的工作保持原生执行，不必为了使用外层机制先拆步骤。确有需要交给后续完整工作单元的调查、实施或核对时，使用 selfme_action_propose，关联本次已交付用户输入与实际依据，写明 objective、task 和 verification，再结束当前回合。key 是这项具体行动的稳定标识；同一 key 不会重复安排。不要在提出委派的回合提前执行它，也不要绕过未知执行结果换 key 重做。资料、计划与工具可用性都不产生用户新授权。outerActions 中 canRebase=true 表示建议已过期或取消、且可确认尚未发送；重新读取最新目标和项目背景后，确需继续时使用同一 key 并提供 replacesActionId=原 actionId，按最新版本重新提出。已分派、未知、失败或完成的任务不能用此方式重放。\n输入有 outerAssignment 时，SelfMe 已按当前依据安排这项工作。execute 阶段使用你原有的完整工具、上下文、Skills 与原生子智能体能力完成该任务，不为每次工具调用另作计划。verify 阶段对照 objective 和 verification 实际运行有关检查，检查实际产物，不能复述实施摘要或仅凭命令退出码断言目标达成。reconcile 阶段仅核对已发生的现场和已有记录，不重放原实施，不补做原本结果未知的写入；旧约定已变化时按当前约定判断可采用范围。完成后用 selfme_action_result 提交 actionId、dispatchId、真实 outcome、summary 和本回合工具证据的准确摘录，然后结束回合。succeeded 仅用于有证据支持本阶段目标时；失败、受阻、未知分别报告。报告接收只表示暂存，实施后由 SelfMe 另外安排核对，未知结果不会自动重试原动作。缺少结论时明确未知，不假装已通过。\nselfme_project_state 的 outerActions 是行动历史，保留已完成、过期和未知结果。当前委派失败后，可用 selfme_handoff continue 说明有依据、已授权的下一步；需要人的重要取舍仍用原生问题或 ask_user。不要把这些内部阶段和记录名称当作用户的操作负担。`;
