<h1 align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/wordmark-dark.webp">
  <img src="./.github/images/wordmark-light.webp" width="210" alt="SelfMe">
</picture>
</h1>

<p align="center">
  <strong>让 AI 接着做，你始终跟得上。</strong><br>
  SelfMe 是一款开源的桌面智能体应用，支持在 macOS 和 Windows 上接入 Codex、Claude Code 等 AI 工具。
</p>

<p align="center">
  <a href="./README.md" lang="en">English</a> · <a href="https://selfme.ai/#get"><strong>下载</strong></a> · <a href="#快速开始">快速开始</a> · <a href="https://selfme.ai/docs/">文档</a> · <a href="https://github.com/Q1D40/selfme/releases">历史版本</a>
</p>

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/desktop-zh-dark.webp">
  <img src="./.github/images/desktop-zh-light.webp" width="100%" alt="SelfMe 桌面端。左侧是同一项目的多段对话，中间是回归测试结果和之前确认的两项决定，右侧是任务调度代码的差异。">
</picture><br>
<em>审阅 SelfMe 的任务调度代码。改动取自本仓库，对话为演示数据。</em>
</p>

AI 一次改了几十个文件。**几段对话前定下的规则，这次都落实了吗？**

你可以直接问 SelfMe。上图中，它找回了关于任务结束和排队的两条约定，说明这次改动保留了哪些行为，也指出了本地测试还没覆盖的真实账号环境。你可以据此决定是否继续联调。

## 换个对话，沿用之前的决定

设计、实现和验收可以分开聊。在同一个项目里，SelfMe 会从已有记录中选取与当前任务相关的背景，减少反复交代。想知道一条决定为什么适用于这次工作，可以从「本轮背景」回到当时的原话。

临时想到的问题，可以让 SelfMe 先记到「待讨论」里。以后再打开，既能找到当时的提问，也能看出哪些事讨论过就结束了，哪些**待落实**，哪些已经有了实施记录。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/history-zh-dark.webp">
  <img src="./.github/images/history-zh-light.webp" width="100%" alt="左侧展开本轮背景，逐条显示已确认的决定和原文引用。右侧的待讨论清单分别列出待讨论事项和讨论记录。">
</picture>
</p>

对话很长时，SelfMe 可以压缩早期的上下文。值得沿用的经验保存在**项目记忆**里，附有来源和适用条件。开启「自动做梦」后，SelfMe 会在空闲时整理新材料、合并重复记录。

## 工作交给 AI，方向随时能调整

- **补充要求。** 任务运行时照常发消息。独立的事留在队列里，想纠正当前做法就点「加入当前任务」。多久生效取决于所用工具。暂停后可以继续。结束任务会停止后续操作，保留已经写入的文件。
- **试用成果。** 在应用内预览网页、PDF、Word 文档和图片。需要验证交互时，可以让智能体在浏览器或获准操作的应用窗口里实际走一遍流程。可用操作取决于工具、环境和权限。
- **追溯细节。** 对某个结果有疑问，可以在回复旁对照源文件和修改差异。操作记录保留了工具报告的文件读写、命令和审批信息。

### 离开一段时间，回来还能接上

**项目大纲**把散落在多段对话和文件里的工作按功能组织起来。即使不熟悉代码结构，也能从自己关心的功能看起，了解它能做什么、跟哪些部分有关、还有什么没验证。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/outline-zh-dark.webp">
  <img src="./.github/images/outline-zh-light.webp" width="100%" alt="项目大纲中「暂停与结束任务」的详情显示使用方式、范围与限制、相关功能和三项核对记录，下方可以继续解释、检查或讨论修改。">
</picture>
</p>

想接着做哪一项，可以直接带回对话，请 SelfMe 解释、检查或讨论修改。可用操作取决于已有记录和文件。对于其他类型的项目，大纲可以按文档章节展开，也能把分散的任务整理成工作回顾。

### 让智能体复查自己的工作

开启**持续改进**后，新交付、文件变化或新线索都可以触发复查。选「先确认」，你可以看过问题的复现过程再决定修哪几项。选「自动改进」，SelfMe 会在既定范围内修复并复验，达到轮数上限后停下。新发现的需求会单独列为建议，由你决定是否采纳。

## 开口，让 AI 操作你的电脑

开启 **觉醒（Beta）**，直接说出你想做的事。SelfMe 会根据屏幕上的内容判断怎么做，在应用之间切换，用鼠标和键盘完成操作并核对结果。你可以随时提问、改口或叫停。

> 收起文件栏，把测试拖到代码右边，我要对照着看。

<p align="center">
<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="./.github/images/awaken-zh-dark-still.webp">
  <source media="(prefers-reduced-motion: reduce)" srcset="./.github/images/awaken-zh-light-still.webp">
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/awaken-zh-dark.webp">
  <img src="./.github/images/awaken-zh-light.webp" width="100%" alt="觉醒收起 VS Code 的文件资源管理器，把测试标签拖到右侧。左边是 parking.ts，右边是 parking.test.ts。">
</picture><br>
<em>在 VS Code 中分栏对照 · 觉醒操作示意</em>
</p>

觉醒是可选功能，使用自己的 OpenAI API 密钥，单独计费。开启后，语音、提交的文字和觉醒图标所在的整块屏幕会发送给 OpenAI。[觉醒指南](https://selfme.ai/docs/awaken.html)

## 把成熟的做法留给下一次

平时直接和 SelfMe 聊。用 `+` 添加文件、文件夹和工具，用 `@` 搜索或点名专家。想听听不同意见时，可以请多位专家分别检查同一份成果，由 SelfMe 汇总，也可以直接追问其中一位。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/workbench-zh-dark.webp">
  <img src="./.github/images/workbench-zh-light.webp" width="100%" alt="对话中的添加菜单和「产品与交互设计」工作台。可以先查看工作流程、技能和专家，再选择从哪个环节开始。">
</picture>
</p>

- **专家**有明确的职责和可查看的工作指令。SelfMe 和专家可以分别使用不同的本机 AI 工具，共用本次对话的审批设置。各工具自身的权限限制仍然生效。
- **专业工作台**把流程、技能、专家和指令组合起来。16 个内置工作台涵盖开发、设计、研究、写作等工作。可以从头开始，也能带着已有成果，只做其中几个环节。
- **技能与插件**让同一套方法可以反复使用。技能可附带脚本、模板和参考文件。插件把相关的方法与工具组织在一起，可以查看所含技能和清单。
- **连接器**按授权访问 GitHub、腾讯文档和自定义 MCP 服务。能读取或修改什么，取决于服务本身和你授予的权限。

一套做法用顺了，可以在对话里请 SelfMe 据此创建技能、插件、专家或工作台。先查看和编辑草稿，满意后再保存。

## 快速开始

在对话里工作，接入下列任一工具即可。无需注册 SelfMe 账号。登录、模型和费用取决于你使用的工具与服务。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/tools-dark.webp">
  <img src="./.github/images/tools-light.webp" width="100%" alt="八款工具及启动命令。Codex（codex）、Claude Code（claude）、Antigravity CLI（agy）、Grok Build（grok）、Kimi Code（kimi）、Qwen Code（qwen）、MiniMax Code（mcode）和 DeepSeek Harness（dsh）。">
</picture>
</p>

1. **打开 SelfMe。** [下载 SelfMe](https://selfme.ai/#get)，按[安装指南](https://selfme.ai/docs/install.html)完成安装。也可以[从源码运行](#本地开发)。
2. **连接工具。** 在「设置 → AI 工具」选中一款工具，点「检测」。如果看到「安装」按钮，可以直接安装。需要登录时，点「在终端打开」，完成后回到 SelfMe 点「重新检测」。
3. **开始工作。** 新建对话，直接提出要求。需要在已有目录里工作时，新建项目并关联文件夹，以后的对话也可以使用这个项目的背景。

切换界面语言请前往「设置 → 通用 → 语言」。你也可以在消息里单独指定回复或交付文件的语言。

<details>
<summary><strong>工具命令与连接排查</strong></summary>

「检测」成功表示 SelfMe 找到了工具。还要完成一次实际请求，才能确认账号、所选模型和服务都能正常工作。

- 从这款工具的「在终端打开」进入，在同一目录试一个简短问题。核对账号、当前模型和服务是否可用。
- 终端可用时，回到 SelfMe 核对默认助手和本次对话实际选用的工具。专家也可以单独选择工具。
- 如果仍然失败，记录系统、SelfMe 版本、工具版本、操作步骤和脱敏后的报错，再[提交问题](https://github.com/Q1D40/selfme/issues/new?template=bug.yml)。

| 工具             | 命令     |
| ---------------- | -------- |
| Codex            | `codex`  |
| Claude Code      | `claude` |
| Antigravity CLI  | `agy`    |
| Grok Build       | `grok`   |
| Kimi Code        | `kimi`   |
| Qwen Code        | `qwen`   |
| MiniMax Code     | `mcode`  |
| DeepSeek Harness | `dsh`    |

</details>

## 数据、权限与费用

- **本机保存。** 项目和对话保存在电脑上。对话框的语音输入在本机转写，先进入草稿。导出的 SelfMe 数据备份**未经加密**，请妥善保管。
- **外部服务。** AI 工具、浏览器和连接器可能将任务内容发送到外部。专家协作、记忆整理和持续改进也可能消耗服务额度。
- **运行条件。** 任务依赖本机保持运行。电脑休眠或关机可能中断执行，电脑操作还需要相应的系统授权。

[数据保存、删除与备份](./PRIVACY.md) · [私下报告安全问题](./SECURITY.md)

## 工作原理

在对话中，**SelfMe Harness** 为每次任务选取相关的项目背景，准备所需的技能与工具，按需协调专家。你选择的本机 AI 工具根据自身配置调用模型。操作、审批和结果会回到对话里，供你核对，也供后续任务参考。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/architecture-zh-dark.webp">
  <img src="./.github/images/architecture-zh-light.webp" width="100%" alt="SelfMe Harness 协调桌面应用、项目记录、工作台与技能、本机 AI 工具、扩展和项目文件。">
</picture>
</p>

## 本地开发

需要 Git、Node.js **24.11 或更高版本**和 npm。自动检查使用 Node.js 26。macOS 需安装 Xcode 命令行工具。构建 Windows 电脑操作组件需安装最新版 .NET 10 SDK，随包运行库至少为 10.0.16。

```sh
git clone https://github.com/Q1D40/selfme.git
cd selfme
npm ci
npm run build
npm start
```

首次构建会下载并校验语音模型和本机语音组件。首次启动还可能下载 Electron，请确保可以访问 GitHub 和 npm 软件源。开发版使用独立的 `SelfMe-dev` 数据目录。

| 命令            | 用途                                   |
| --------------- | -------------------------------------- |
| `npm run dev`   | 启动桌面应用并实时更新界面             |
| `npm test`      | 运行无需真实 AI 账号的自动化测试       |
| `npm run check` | 检查格式与发行声明，构建应用并运行测试 |

## 参与贡献与反馈

欢迎从一个可复现的问题、一处翻译或一个回归测试开始。涉及新能力、交互方向或权限范围的改动，请先说明想解决的问题。提交公开材料前，请移除凭据、私人路径和对话内容。

[报告问题](https://github.com/Q1D40/selfme/issues/new?template=bug.yml) · [提出建议](https://github.com/Q1D40/selfme/issues/new?template=proposal.yml) · [贡献指南](./CONTRIBUTING.md) · [更新记录](./CHANGELOG.md) · [官网仓库](https://github.com/Q1D40/selfme-website)

## 许可与品牌

SelfMe 的原创代码采用 [MIT 许可证](./LICENSE)。分发软件或其重要部分时，请保留版权和许可声明。本地构建和参与贡献时可以保留 SelfMe 标识。以独立产品发行时，请使用自己的名称与视觉标识。详见[品牌使用规则](./TRADEMARK.md)和[第三方资源说明](./THIRD_PARTY.md)。
