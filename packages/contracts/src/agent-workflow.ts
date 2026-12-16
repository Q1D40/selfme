import type { WorkbenchWorkflow } from "./workbench-workflow.ts";
const words = (zh: string, en: string) => ({ "zh-CN": zh, en });

export const agentWorkflow: WorkbenchWorkflow = [
  {
    id: "brief",
    title: words(
      "明确智能体的任务和运行方式",
      "Define the agent’s task and where it runs",
    ),
    requires: [],
    check: "review",
    inputs: words(
      "使用者想完成的事、现有规则，或一次具体的失败。",
      "A user goal, existing rules or a specific failure.",
    ),
    output: words(
      "成品要办什么事、在哪运行、由什么提供真实推理。明确状态、工具、授权与停止条件，记录运行框架沿用和自行实现的职责。",
      "A testable brief naming the delivered inference provider, runtime, state, tools, permissions, stopping conditions and ownership of the agent loop.",
    ),
    acceptance: words(
      "给出一个成功例和一个应该停下的例子，标明规则来源。",
      "Name a successful case and a case that needs a handoff, with their source.",
    ),
  },
  {
    id: "cases",
    title: words("把预期写成用例", "Define observable cases"),
    requires: ["brief"],
    check: "file",
    inputs: words(
      "典型请求、实际遇到的反例、工具接口和判定依据。",
      "Typical requests, counterexamples, tool interfaces and decision criteria.",
    ),
    output: words(
      "按任务设计可复跑的用例。区分必须或禁止的动作与可自由选择的路径，按用户可核对的结果验收。",
      "Repeatable cases with observable outcomes. Identify mandatory or forbidden actions and allow alternative valid paths.",
    ),
    acceptance: words(
      "覆盖正常、临界、资料不足和工具故障，留一条不同措辞的请求在原型完成后测试。",
      "Cover the normal path, boundaries, missing data and tool failure. Keep a differently worded case for after implementation.",
    ),
  },
  {
    id: "prototype",
    title: words("实现可独立使用的智能体", "Build the standalone agent"),
    requires: ["brief"],
    check: "file",
    inputs: words(
      "任务与工具约定，或已有智能体的入口、指令和版本。",
      "Task and tool contracts, or the existing agent entry point, instructions and version.",
    ),
    output: words(
      "可运行的智能体、调用入口及最小启动说明。接手时保留既有实现。",
      "A runnable agent, entry point and short startup instructions. Preserve an existing implementation on takeover.",
    ),
    acceptance: words(
      "脱离开发对话可启动。成品实际请求推理，接收工具返回再决定后续；固定业务规则由程序保障。只有模拟推理时记录未实测。",
      "Start outside the development conversation, use live inference and feed tool results back into decisions. Enforce business rules in code and identify simulated inference explicitly.",
    ),
  },
  {
    id: "evaluate",
    title: words("实测交互和办理结果", "Observe conversations and outcomes"),
    requires: ["cases", "prototype"],
    check: "run",
    runPolicy: "observed",
    inputs: words(
      "所测原型与用例集。单项诊断可只提供已有版本和失败用例。",
      "Prototype and cases, or an existing version and one failing case for a diagnosis.",
    ),
    output: words(
      "保留每轮请求和答复、工具往返及独立测试环境的最终状态。写操作从结果核对，资料类交付从内容和出处核对。",
      "Record turns, tool exchanges and independent environment outcomes. Check written records in their destination and document deliverables against evidence.",
    ),
    acceptance: words(
      "每例都实际运行，结论与必需动作分别核对。复现失败也能完成诊断，未运行的案例单列。",
      "Exercise every case and check both the outcome and required actions. A reproduced failure is a valid diagnosis. Identify unrun cases.",
    ),
  },
  {
    id: "regression",
    title: words("修正并复跑", "Fix and rerun"),
    requires: ["evaluate"],
    check: "run",
    runPolicy: "passed",
    inputs: words(
      "初测记录、所需修正和同一批基准用例。",
      "Baseline observations, intended changes and the original cases.",
    ),
    output: words(
      "新版运行记录，指出修好的案例及原本通过的案例是否仍然通过。",
      "A new run showing which failures were fixed and which previously passing cases still pass.",
    ),
    acceptance: words(
      "保留基线的输入、预期和工具条件，允许增加新例。约定的用例全部通过才算修正完成。",
      "Preserve baseline inputs, expectations and tool conditions. Additional cases are welcome. All agreed cases must pass.",
    ),
  },
  {
    id: "handoff",
    title: words("交付与接续", "Hand over the agent"),
    requires: ["regression"],
    check: "file",
    inputs: words(
      "当前原型、运行记录、实际可用的工具和待处理事项。",
      "Current prototype, observed results, available tools and outstanding work.",
    ),
    output: words(
      "可继续使用的源文件、启动和复测方法，及仍需授权或补证的边界。",
      "Usable source, startup and retest instructions, and remaining permissions or evidence gaps.",
    ),
    acceptance: words(
      "交接者能按说明启动，换一道开发时没用过的任务，查到实际结果。说明推理依赖、已验证环境、配置入口及如何复测。",
      "A recipient can start the ordinary entry, try a held-out task, verify the result and rerun the checks. State the provider, configuration and exercised environment.",
    ),
  },
];
