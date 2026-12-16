import type { WorkbenchWorkflow } from "./workbench-workflow.ts";

const words = (zh: string, en: string) => ({ "zh-CN": zh, en });

export const reconstructionWorkflow: WorkbenchWorkflow = [
  {
    id: "scope",
    title: words(
      "确定要解释或重建的范围",
      "Define the question or rebuild scope",
    ),
    requires: [],
    check: "review",
    inputs: words(
      "已有软件、用户关心的行为、可用的旧数据和运行环境。",
      "The original software, the question, existing data and operating environment.",
    ),
    output: words(
      "记录原件与版本，并明确要交付一个答案、接手说明、单个功能还是整款应用。",
      "Identify the original build and whether the user needs an answer, handover notes, one feature or a whole application.",
    ),
    acceptance: words(
      "写出能让用户判断做完的一项实际操作。只在不同理解会改变交付时请用户选择。",
      "Describe an observable result. Ask for a choice only when different interpretations change the deliverable.",
    ),
  },
  {
    id: "inspect",
    title: words("查验原软件与行为线索", "Inspect the original release"),
    requires: ["scope"],
    check: "release-evidence",
    inputs: words(
      "原始发布文件。比较版本时分别保留各自的文件与分析结果。",
      "An original release file. Keep each build and its results separately when comparing versions.",
    ),
    output: words(
      "标明原件和发现的位置。解释编译后的逻辑时，定位函数并引用伪代码；需要确认运行表现时再对照实际操作。",
      "Identify the release and the location of the finding. Locate and cite the decompiled function for compiled logic. Check runtime behavior separately when needed.",
    ),
    acceptance: words(
      "工具结果中的软件指纹与原件一致。区分观察、推断和未知项，明确哪些问题还需要运行验证。",
      "Match the tool’s artifact fingerprint to the original. Distinguish observations, inferences and open questions.",
    ),
  },
  {
    id: "behavior",
    title: words("整理可复现的行为", "Document reproducible behavior"),
    requires: ["inspect"],
    check: "file",
    inputs: words(
      "指定功能、版本线索、样例数据和可重复的运行观察。",
      "Requested features, release evidence, sample data and repeatable observations.",
    ),
    output: words(
      "用输入、操作与可观察结果说明正常和异常情况。接手说明标出数据格式、接口和仍需核实的部分。",
      "Describe inputs, actions and outcomes including failures. Record data formats, interfaces and remaining unknowns for a handover.",
    ),
    acceptance: words(
      "另一人能按说明复现约定行为。无法运行的部分明确标为仅有静态线索。",
      "Another person can reproduce the specified behavior. Identify findings supported only by static inspection.",
    ),
  },
  {
    id: "rebuild",
    title: words("选择技术栈并实现", "Choose the stack and build"),
    requires: ["behavior"],
    check: "file",
    inputs: words(
      "需要保留的文件、接口、交互或平台要求，以及用户决定改变的地方。",
      "Required file, interface, interaction and platform compatibility, plus intentional changes.",
    ),
    output: words(
      "可运行的新实现、源码和启动方法。记录是否沿用原技术栈，以及会影响维护或兼容性的理由。",
      "A runnable implementation, source and launch instructions. Explain stack choices that affect compatibility or maintenance.",
    ),
    acceptance: words(
      "从普通入口可独立使用。按约定交付一个功能或整款应用，同时保留旧应用及旧数据。",
      "The requested feature or application works through its normal entry. Preserve the original release and data.",
    ),
  },
  {
    id: "compare",
    title: words("用同一组场景核对新旧结果", "Compare old and new outcomes"),
    requires: ["rebuild"],
    check: "behavior-match",
    inputs: words(
      "原版、新实现、相同输入和从两边分别取得的输出。",
      "Original, rebuild, the same inputs and outputs captured separately from each.",
    ),
    output: words(
      "逐项列出相同之处、有意改变之处、失败与未验证项，并交付可复跑的方法。",
      "Matched cases, intentional changes, failures and unverified scope, plus repeatable steps.",
    ),
    acceptance: words(
      "两版分别运行。同一项输入的输出实际可比对。有意变化另与预期结果对照，差异可以定位。",
      "Run both releases. Compare actual outputs for each shared input. Verify intentional changes against their expected output.",
    ),
  },
];
