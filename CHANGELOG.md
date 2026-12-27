# 更新记录 · Changelog

[English](#english) · [GitHub Releases](https://github.com/Q1D40/selfme/releases)

这里记录用户能感知的变化。已发布的版本、安装包与系统要求以 GitHub Releases 为准。

## [0.1.14](https://github.com/Q1D40/selfme/releases/tag/v0.1.14)

- **启动体验**　工作区准备好就直接打开。加载较慢时，先显示与当前外观一致的 SelfMe 标志，再为仍在读取的内容显示占位。等待过久时可以重新加载。
- **更新提示**　修复了更新绿点跑到窗口右上角的问题。现在它显示在左下角的「设置」图标上。
- **开发版**　只在手动点击「检查更新」时查询正式版。正式版仍会在启动后自动检查更新。

## [0.1.13](https://github.com/Q1D40/selfme/releases/tag/v0.1.13)

- **专家协作**　展开摘要，查看每项工作由谁负责、用了什么工具、还在等什么。点名请专家分别回答时，摘要显示已收到的答复数。工具自行发起的子任务单独统计。
- **补充与接续**　给专家追加要求后，可以看到还有几条等待送达。任务结束时会标出未送达的补充。断线后若执行结果不明，接续时会先核对已有操作。
- **核对结果**　在「查看过程」中追溯结论依据，区分意见已读、已采纳和文件已合入。发生冲突时，如有「定位副本改动」或文件链接，可以点开核对差异。

## [0.1.12](https://github.com/Q1D40/selfme/releases/tag/v0.1.12)

- **模型与参数**　在「设置 → AI 工具」分别设置 SelfMe 和专家使用的工具与模型。也可以只为一位专家或当前对话的某位成员调整推理强度、思考模式或速度。可选项取决于工具和模型。
- **跟随默认值**　选择「自动」让工具决定单项参数，用「恢复默认」撤销整组单独设置。修复了 Codex 启用 Fast 后界面未能识别的问题。已保存的工具偏好会迁移到使用它们的角色和对话。
- **觉醒（Beta）**　保留快捷键和操作节奏，移除个人偏好输入框。操作节奏只在本机生效。

## [0.1.11](https://github.com/Q1D40/selfme/releases/tag/v0.1.11)

- **觉醒（Beta）**　普通操作遇阻时会重新查看画面。需要补充信息时，直接说或打字回答。本人验证后点一次「继续」，觉醒会先核对结果，避免重复操作。
- **对话草稿**　可以先看草稿，再口述确认或点「放入对话」。也可以明确要求直接追加到当前 SelfMe 对话的输入框。已有文字和附件会保留，消息不会自动发送。

## [0.1.10](https://github.com/Q1D40/selfme/releases/tag/v0.1.10)

- **觉醒（Beta）**　用语音或文字告诉 SelfMe 你想做什么。它可以指出屏幕上的控件、点击、拖动、输入和切换应用。你可以随时补充要求、改口或叫停。
- **使用前**　在「设置 → 觉醒」配置 OpenAI API 密钥并检查权限。测试连接和使用都可能产生 API 费用。开启后，语音、提交的文字和觉醒图标所在的整块屏幕会发送给 OpenAI。关麦后画面仍在共享。[使用指南](https://selfme.ai/docs/awaken.html)
- **指针**　更新了电脑操作与浏览器指针的轮廓，便于在不同底色上辨认。

## [0.1.9](https://github.com/Q1D40/selfme/releases/tag/v0.1.9)

- **个人记忆**　在「设置 → 通用」选择只记住你指定的偏好，或允许 SelfMe 从今后的对话中学习。换项目或换工具时可沿用相关偏好。默认关闭，随时可以查看、修改和删除。

## [0.1.8](https://github.com/Q1D40/selfme/releases/tag/v0.1.8)

- **长对话导航**　每条提问都有独立的短线，颜色随当前可见的问答变化。悬停可预览问题、回复和发送时间。长对话中可以单独滚动导航，点击短线才跳到原文。
- **消息书签**　在预览卡片里标记重要问答，重新打开对话后仍可找到。导航需要滚动时，可以切换到「只看书签」。
- **消息操作**　悬停可复制和引用消息。重新编辑自己发过的消息时，文字和附件会追加到当前草稿，原消息保留。选中文字即可加入讨论清单，之后能从清单回到原话，包括专家回复。

## [0.1.7](https://github.com/Q1D40/selfme/releases/tag/v0.1.7)

- **macOS 电脑操作**　在设置或任务中，点「开启」即可申请缺少的权限。升级后如果系统开关已打开但权限仍未生效，SelfMe 会在你点击时尝试清理当前应用的该项旧记录，再向系统申请。回到应用后自动复查。

## [0.1.6](https://github.com/Q1D40/selfme/releases/tag/v0.1.6)

- **电脑操作**　窗口面板会显示正在查看、等待下一步和本组点击进度。继续被打断的连续点击时，SelfMe 会提供已确认的次数，便于工具核对后再操作。
- **结果核对**　原生工具报错后，若后续核对长时间没有响应，任务会暂停。电脑或网页操作的参数错误若未纠正，任务会保留在待核对状态。
- **工具与权限**　把浏览器偏好传给当前工具。对话权限结合工具实际支持的模式显示。macOS 升级后，先前有效的权限如果失效，可直接选择重新授权。

## [0.1.5](https://github.com/Q1D40/selfme/releases/tag/v0.1.5)

- **浏览器操作**　在独立窗口观察持续悬停时，单击文本框后没有输入，网页指针会在核对目标后恢复悬停，保留输入焦点。指针实际离开过目标时，连续时长重新计算。
- **接手与继续**　在 SelfMe 的独立窗口里接手操作后，可从原对话点「继续操作」或直接说明下一步。任务会带上原页面和已执行的次数，重新核对后继续。连续点击期间会优先让出输入位置。
- **进展与回复**　操作记录区分正在恢复和已中断的悬停。工具报告重试时显示进展。选项回复留在对话里，去掉重复的「已发送」提示。

## [0.1.4](https://github.com/Q1D40/selfme/releases/tag/v0.1.4)

- **电脑操作**　打开新网页时，可在支持的 Chrome 或 Edge 窗口选择卡中选择「使用独立窗口」。网页指针独立工作，无需授权操作已有窗口。macOS 上改进了窗口识别，减少切换应用、调整窗口大小或页面标题改变后找不到目标的情况。
- **持续悬停**　移动鼠标或点击空白处通常不会触发接管。网页指针离开目标后，SelfMe 会核对原控件和位置，再恢复悬停并重新计时。使用系统鼠标时，SelfMe 最多等待 15 秒让你移回原目标。
- **接管操作**　悬停或连续点击期间，检测到你操作目标控件或输入文字时，SelfMe 会暂停自动操作。

## [0.1.3](https://github.com/Q1D40/selfme/releases/tag/v0.1.3)

- **电脑操作**　macOS 上，允许打开应用后，SelfMe 会尝试恢复隐藏的窗口。找不到窗口时会提示如何继续。连续两次无法确认输入位置时会暂停，等你选中输入框。
- **浏览器操作**　可在同一目标上连续悬停，最长 10 分钟。操作记录显示已核对的时长。目标消失或页面被接手时，计时中断。
- **执行记录**　修复部分 AI 工具返回非零退出码时，命令仍显示为已完成的问题。

## [0.1.2](https://github.com/Q1D40/selfme/releases/tag/v0.1.2)

- **应用内更新**　正式版可在应用内下载和校验新版。下载可取消或重试，已完成的下载可在下次打开时复用。重启安装前会检查进行中的工作。0.1.0 和 0.1.1 仍需手动安装一次新版。
- **更新说明**　按界面语言和系统展示改动，提供对应版本的完整发布说明。
- **电脑操作**　继续任务时重新核对授权窗口，避免重复请求控制。定时悬停显示倒计时，操作记录保留已核对的时长。结束任务后清除过期的暂停提示。
- **macOS 权限**　授权后自动复查，避免屏幕录制沿用旧的检查结果。

## [0.1.1](https://github.com/Q1D40/selfme/releases/tag/v0.1.1)

- **macOS 授权**　在「设置 → 电脑操作」中直接申请屏幕录制或辅助功能。若系统已开启权限但应用仍无法使用，可单独重新授权。检查权限不会清除已有记录。
- **电脑操作**　当操作目标是 SelfMe 自身，或窗口与本次授权不符时，SelfMe 会暂停本轮任务。DeepSeek Harness 的电脑操作请求会显示授权范围和可用选项，使用系统鼠标和键盘时会单独提示。
- **软件更新**　正式版从官网获取版本信息。启动检查失败后会在后台重试一次。手动检查失败时，可以重试或前往 GitHub 查看发布版本。
- **开发版**　SelfMe Dev 使用独立的应用标识、图标和本地数据目录。正式版继续使用原来的数据目录。

## [0.1.0](https://github.com/Q1D40/selfme/releases/tag/v0.1.0)

### 系统要求与验证范围

- 首版面向 macOS 14 及以上版本和 Windows 11 及以上版本。两个平台均提供 ARM64 和 x64 安装包。
- 安装和启动测试使用 Apple 芯片 Mac 和 Windows 11 ARM64 虚拟机。Intel 版通过 Rosetta 运行，Windows x64 版通过系统兼容层运行。尚未在 Intel Mac、原生 x64 Windows 电脑或 macOS 14 上验证。

### 首版功能

- **对话与执行**　接入八款本机 AI 工具，支持排队、运行中补充要求、暂停和结束任务。可以查看操作、审批请求、文件变化和成果。运行中干预和接续能力随工具而异。
- **项目与记忆**　跨对话保留有出处的约定。通过大纲回顾成果，跟进讨论和落实情况，在适用的项目中检查已有工作并评估改进建议。
- **专家与工作台**　可以在同一段对话中提及多位专家，分别指定工具。工作台提供可查看的步骤、技能、专家和试用样例。可以从对话起草技能、插件、专家和工作台。
- **资料与操作**　支持文件预览、浏览器和电脑操作、GitHub 与腾讯文档连接器，以及自定义 MCP 服务。实际访问范围取决于所用工具、账号和权限。
- **桌面体验**　支持本机语音转写、浅色和深色主题，以及本地数据导出和恢复。[备份说明](./PRIVACY.md#删除与备份)列出了需要另外保管的材料。
- **软件更新**　启动时检查稳定版，在设置中查看本语言的更新说明。点击下载后，由浏览器获取对应系统和架构的安装包，自行选择安装时间。

### 语言与可用性

- 内置技能、专家指令和工作台样例支持简体中文与英文。切换语言保留当前任务的指令、已选材料和个人副本。
- 修正了英文界面的预览按钮和单项操作文案。窄窗口下，改进建议的依据标签有更多空间。

## English

This log covers user-visible changes. See [GitHub Releases](https://github.com/Q1D40/selfme/releases) for published versions, downloads, and system requirements.

### [0.1.14](https://github.com/Q1D40/selfme/releases/tag/v0.1.14)

- **Startup**　The workspace opens as soon as it’s ready. On slower launches, SelfMe shows its logo in your theme, then placeholders for content still loading. If startup takes unusually long, you can reload.
- **Update indicator**　The green dot now appears on the Settings icon at the bottom left. Fixed a positioning issue that placed it in the top-right corner of the window.
- **Development builds**　SelfMe Dev checks for stable releases only when you select **Check for updates**. Stable builds still check automatically after startup.

### [0.1.13](https://github.com/Q1D40/selfme/releases/tag/v0.1.13)

- **Expert collaboration**　Expand the summary to see who’s handling each task, which tool they’re using and what they’re waiting for. When you ask experts to reply separately, the summary counts replies received. Subtasks started by a tool are counted separately.
- **Follow-ups and recovery**　See how many instructions are awaiting delivery and which tasks ended with undelivered instructions. If a connection drops and the outcome is unclear, SelfMe checks what happened when you resume.
- **Reviewing results**　Open **View activity** to trace a finding to its source. Check whether feedback was read or adopted and whether file changes were merged. If an expert’s working copy conflicts with your project, use **Locate proposed change** or a linked filename, when available, to compare the files.

### [0.1.12](https://github.com/Q1D40/selfme/releases/tag/v0.1.12)

- **Models and options**　Set defaults for SelfMe and experts in Settings → AI tools. Override them for one expert or for a single member in a chat. Reasoning effort, thinking mode and speed depend on the tool and model.
- **Following defaults**　Auto lets the tool choose one option. Reset clears the whole override. SelfMe now recognizes Codex Fast mode after a refresh. Existing tool preferences carry over to the roles and chats that use them.
- **Awaken (Beta)**　The shortcut and action pace remain available. The personal preference field has been removed. Action pace stays on your device.

### [0.1.11](https://github.com/Q1D40/selfme/releases/tag/v0.1.11)

- **Awaken (Beta)** checks the screen again when an action stalls. Answer follow-up questions by voice or text. After personal verification, click **Continue** once. Awaken checks the result before resuming.
- **Chat drafts** can be previewed and accepted by voice or with **Insert in chat**. You can also ask Awaken to append text directly to the current SelfMe chat box. Existing text and attachments stay in place. Nothing is sent automatically.

### [0.1.10](https://github.com/Q1D40/selfme/releases/tag/v0.1.10)

- **Awaken (Beta)** · Tell SelfMe what you want to do by voice or text. It can point out controls on your screen, click, drag, type and switch between apps. Add instructions, change direction or stop at any time.
- **Before you start** · Set up your OpenAI API key and check permissions in **Settings → Awaken**. Connection tests and sessions can incur API charges. While active, Awaken sends your voice, submitted text and the entire display with its icon to OpenAI. Muting leaves screen sharing on. [User guide](https://selfme.ai/en/docs/awaken.html)
- **Pointer** · A new outline makes the browser and Computer Use pointer easier to see against different backgrounds.

### [0.1.9](https://github.com/Q1D40/selfme/releases/tag/v0.1.9)

- **Personal memory** · Let SelfMe remember preferences on request or learn them from future conversations. Relevant preferences can follow you across projects and tools. This is off by default. Review, edit or delete entries under **Settings → General**.

### [0.1.8](https://github.com/Q1D40/selfme/releases/tag/v0.1.8)

- **Long conversations** · Each question has its own mark. The marks highlight the turns on screen. Hover to preview a question, the reply and the time you sent it. Scroll the marks independently and click one to jump to the original.
- **Bookmarks** · Bookmark a turn from its preview and find it again when you reopen the conversation. When the navigation scrolls, choose **Bookmarks only** to narrow the list.
- **Message actions** · Hover to copy or quote a message. **Edit again** appends your text and attachments to the current draft and keeps the original. Select a passage to add it to the discussion list and return to the source later, including replies from experts.

### [0.1.7](https://github.com/Q1D40/selfme/releases/tag/v0.1.7)

- **Computer Use on macOS**　Select **Enable** in Settings or a task to request missing access. If a permission has stopped working after an update, SelfMe tries to clear the stale entry for that permission before asking macOS again. The status refreshes when you return.

### [0.1.6](https://github.com/Q1D40/selfme/releases/tag/v0.1.6)

- **Computer Use**　The window panel shows when the tool is inspecting the window, waiting for the next step or clicking through a batch. Resuming includes the confirmed click count so the tool can check the result first.
- **Verification**　SelfMe pauses if a native computer tool hits a communication limit and its follow-up check stops responding. Unresolved computer or browser argument errors now leave the task open for review.
- **Tools and permissions**　SelfMe passes the preferred browser to the active tool and checks supported permission modes. If a previous macOS grant stops working after an update, you can request it again directly.

### [0.1.5](https://github.com/Q1D40/selfme/releases/tag/v0.1.5)

- **Browser control**　Clicking into a text field during a timed hover in a separate window gives you a moment to type. If you leave the field untouched, SelfMe checks the target and resumes hovering without taking focus. Leaving the target restarts the timer.
- **Taking over**　Choose Resume in the conversation or send a new instruction. SelfMe keeps track of the original page and completed clicks so the tool can check the page before continuing. Repeated clicks pause when you focus a text field.
- **Progress and replies**　Activity distinguishes an interrupted hover from an ongoing recovery. Tools can report retries. Your answer stays in the conversation without a separate “Sent” label.

### [0.1.4](https://github.com/Q1D40/selfme/releases/tag/v0.1.4)

- **Computer Use**　When opening a new page in Chrome or Edge, choose “Use a separate window” when offered. Its page pointer works independently, without granting control of an existing window. On macOS, SelfMe is better at finding the selected window after you switch apps, resize it or navigate to a page with a different title.
- **Timed hovers**　Moving the mouse or clicking empty space usually leaves the task running. If the page pointer moves away, SelfMe checks the original control and position before restarting the hover timer. When using the system pointer, SelfMe waits up to 15 seconds for you to return it to the target.
- **Taking over**　During a timed hover or repeated clicks, SelfMe pauses when it detects you using a control or entering text in the target window.

### [0.1.3](https://github.com/Q1D40/selfme/releases/tag/v0.1.3)

- **Computer Use**　On macOS, SelfMe tries to restore hidden windows when you allow it to open an app. If no window is available, SelfMe tells you how to continue. After two unsuccessful focus checks, it pauses so you can select the input field.
- **Browser control**　Hold the pointer over one target for up to 10 minutes. The activity log shows the verified duration. The timer stops if the target disappears or you take over the page.
- **Activity log**　Fixed an issue where commands from some AI tools could appear successful despite a nonzero exit code.

### [0.1.2](https://github.com/Q1D40/selfme/releases/tag/v0.1.2)

- **In-app updates.** Download and verify new releases in SelfMe. Cancel or retry a transfer and reuse a completed download after reopening. SelfMe checks for active tasks before restarting. Versions 0.1.0 and 0.1.1 still need one manual upgrade.
- **Release notes.** Read changes for your language and platform, grouped by topic, with a link to the full release.
- **Computer Use.** Recheck the authorized window on resume and avoid overlapping requests for control. Timed hovers show a countdown and record verified duration. Ending a task clears stale pause messages.
- **macOS permissions.** Recheck access after a grant and refresh stale Screen Recording checks.

### [0.1.1](https://github.com/Q1D40/selfme/releases/tag/v0.1.1)

- **macOS permissions.** Request Screen Recording or Accessibility from Settings → Computer Use. If an enabled permission still fails, you can request it again for SelfMe alone. Checking permissions leaves existing grants intact.
- **Computer Use.** SelfMe pauses the current task if a request targets SelfMe itself or the window no longer matches the one you approved. DeepSeek Harness prompts show the available choices and their scope, with a separate prompt for the system mouse and keyboard.
- **Software updates.** The desktop app checks the SelfMe website for new releases and retries once after a failed startup check. If a manual check fails, you can retry or view releases on GitHub.
- **Development builds.** SelfMe Dev has a separate app identity, icon, and data folder. The release build keeps using its original data folder.

### [0.1.0](https://github.com/Q1D40/selfme/releases/tag/v0.1.0)

#### System requirements and test coverage

- The first release targets macOS 14 or later and Windows 11 or later. Both platforms have ARM64 and x64 installers.
- Installation and startup checks ran on an Apple silicon Mac and a Windows 11 ARM64 virtual machine. The Intel build ran under Rosetta and the Windows x64 build under Windows emulation. Testing on an Intel Mac, native x64 Windows hardware, and macOS 14 is still open.

#### Features

- **Conversations and execution.** Work with eight local AI tools. Queue requests, steer, pause, and end tasks. Inspect actions, approval requests, file changes, and results. Live steering and resumption depend on tool support.
- **Projects and memory.** Carry decisions and their sources across conversations. Revisit results in an outline, follow discussions through implementation, and review work and improvement suggestions in eligible projects.
- **Experts and workbenches.** Mention multiple experts and assign their tools in one conversation. Inspect workflow stages, skills, experts, and samples. Draft skills, plugins, experts, and workbenches in chat.
- **Materials and actions.** Preview files, use a browser or desktop app, and connect to GitHub, Tencent Docs, or a custom MCP service. Access depends on the tool, account, and permissions.
- **Desktop experience.** Transcribe speech on the device, switch themes, and export and restore local data. See the [backup notes](./PRIVACY.md#deletion-and-backups) for items to preserve separately.
- **Software updates.** SelfMe checks for stable releases at startup. Review the release notes in your language and download the installer for your system and architecture through your browser. Install it when ready.

#### Language and usability

- Built-in skills, expert instructions, and workbench samples support English and Simplified Chinese. Switching languages preserves active task instructions, selected materials, and personal copies.
- English preview controls and single-action summaries now use the correct wording. Evidence labels in improvement suggestions have more room in narrow windows.
