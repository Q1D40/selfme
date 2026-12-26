# SelfMe 的数据与隐私 · Data and privacy

[English](#english) · [发送范围](#哪些内容可能离开电脑) · [本机存储](#本机保存什么) · [收回访问](#收回访问权限) · [删除与备份](#删除与备份)

SelfMe 在你的电脑上保存项目和对话，在对话中通过你选择的本机 AI 工具执行任务。开启「觉醒」后，SelfMe 会直接连接 OpenAI。**使用本机工具仍可能把任务内容发送给外部服务。** 发送敏感材料前，请确认工具使用的账号、模型、服务地址和授权范围。

## 哪些内容可能离开电脑

| 使用场景             | 可能传递给谁、传递什么                                                                                                                                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 对话、专家与工作台   | 参与任务的 CLI 及其配置的模型服务、中转服务和扩展可能收到任务描述、引用材料、相关历史、项目背景、工具结果和必要的工作目录信息。                                                               |
| 记忆、大纲和持续改进 | 启用相关能力后，本机工具及其使用的服务可能在空闲时整理项目材料或检查成果。即使没有新发消息，也可能产生模型调用和费用。                                                                        |
| 搜索与网页访问       | 搜索服务和目标网站会收到搜索词、网址、请求或操作。查到的内容可能进入任务上下文，供处理任务的工具使用。                                                                                        |
| 连接器               | GitHub、腾讯文档或添加的 MCP 服务可能收到授权请求、查询参数、选定内容和你允许的写入操作。检测连接也可能向服务查询工具列表。                                                                   |
| 电脑操作             | 授权窗口的画面、可访问控件和操作结果可能进入任务上下文，供相关工具和服务使用。                                                                                                                |
| 软件与工具更新       | 官方直接下载版启动时从 selfme.ai 获取公开版本信息，手动下载或开启自动下载后，应用会从 GitHub 及其文件分发服务获取对应系统与架构的安装包。工具分发站点也可能收到版本检查、下载请求和平台信息。 |

不同专家可以使用不同的工具。一个工具的本地运行方式、隐私设置和授权范围不代表其他工具。启用浏览器、电脑操作或第三方扩展前，请核对要访问的窗口、文件和账号。由 CLI 自行调用的能力也受该工具自身的配置约束。

**语音输入**使用本机听写，文字先进入草稿，发送后按普通消息处理。

### 觉醒

觉醒使用单独配置的 OpenAI API 密钥。测试连接时，SelfMe 会发送预设问题并建立实时连接，不采集声音或画面。测试和实际使用均可能产生 [API 费用](https://developers.openai.com/api/docs/guides/voice-latency-cost?api=live)。

**开启后，OpenAI 会接收你的语音、发送的文字和觉醒标志所在的整块屏幕画面。**画面可能包含其他应用、通知和桌面内容。请先收起敏感信息。切换显示器时，共享范围会跟随标志移动。

执行任务时，SelfMe 还会发送当前画面、前台应用和可见的应用图标名称、近期对话及操作摘要。操作节奏只在本机生效。追问时会带上当前任务的要求、已完成步骤和你的补充。同一任务中，窗口和焦点保持不变时，觉醒可以在同一连接上引用上一次视觉判断，并附上新画面。切换任务后不会沿用该判断的标识。如果你明确要求在 SelfMe 中查找项目或对话，发送的画面可能包含主窗口中可见的对话内容。

**关闭麦克风后，屏幕仍在共享。** 关麦会停止收音并释放设备。需要你接手时，觉醒会暂停声音、画面和操作，恢复后重新查看屏幕。语音连接中断且无法自行恢复时，觉醒停止当前操作。你可以继续打字，也可以点击麦克风重新连接。重连不会重放上条指令。结束觉醒会断开连接并清空本次临时记录。放入 SelfMe 对话的文字会作为草稿保留，发送后按普通消息处理。

为了回到刚才的窗口，觉醒会在本机内存中暂存最近看过的最多 6 个窗口的信息，每个窗口自上次看到起最多保留 3 分钟。处理指令时，当前窗口的可见标签标题、选中情况，以及近期窗口的应用名、可见标签标题和编辑状态可能随画面发给 OpenAI。系统窗口和控件标识只在本机使用。暂停或结束觉醒会清除这份窗口记录。跨窗口填写内容时，觉醒可以在本机用可见的静态文字核对模型读出的短值。核对过程不会读取剪贴板。

在其他应用里，输入文字和点击发送分开处理。为了让你接着说“发送”，觉醒会在本机内存中暂存自己刚输入的消息、对话标识和核对所需的输入区局部画面，最长 60 秒。停止操作、暂停或结束觉醒后，这份核对信息会被清除。只有你明确要求发送，觉醒才会核对联系人、群聊或 AI 助手的对话标题和本次输入的文字，再尝试发送一次。无法确认发送结果时不会自动重发。消息由接收方所在的服务按其规则处理。打开应用时，觉醒可以通过标有该应用名称的入口进入主界面。你也可以明确要求点击当前账号的进入按钮。

遇到弹窗时，觉醒会按你的明确指令选择相应按钮。例如，你可以直接说“关闭这个标签，不保存”。如果你尚未决定是否保存，觉醒会询问并继续听你的回答。为核对选择，同一画面、当前指令和相关问答可能会再次发送给 OpenAI。核对用的窗口与按钮标识只留在本机。若弹窗或操作目标改变，旧的选择不会自动套用。需要输入凭据、验证身份或操作受保护的系统界面时，仍需你本人处理。

觉醒默认静音执行。明确要求朗读时，使用设备上的语音合成。为排查操作中断，本机的 `diagnostics/awaken.jsonl` 只记录时间、动作类型、结果代码和耗时。记录不含语音、转写、画面、应用名、坐标或密钥。文件达到 128 KiB 或超过 7 天未写入后，下次记录会覆盖旧内容。

**仅开发版。** 从源码运行或使用 SelfMe Dev 时，开启觉醒后还会在 `SelfMe-dev/diagnostics/awaken-dev/` 写入排查记录，包括已提交的文字、最终语音转写、当前任务指令、应用名称、窗口和标签的临时编号、操作、结果、耗时及气泡回复。不保存原始录音、屏幕截图、剪贴板内容、标签标题或连接凭据。记录以明文保存，常见密钥会尽量遮盖，仍可能含有个人信息，分享前请检查。最多保留 16 个文件，每个 512 KiB。启动时及运行期间每小时清理已满 24 小时的记录。正式安装包不含这套记录模块。

### 浏览器与个人记忆

SelfMe 管理的浏览器操作使用独立浏览资料，应用内网页预览也有单独的会话。外部打开的网页使用所选浏览器的环境。

个人记忆默认关闭。开启后，SelfMe 可将相关偏好带到其他项目和对话，当前 AI 工具及其服务可能收到这些内容。选择「自动学习」还允许从今后的对话中学习偏好。你可以在「设置 → 通用 → 个人记忆」查看、修改、删除或关闭。删除记忆不会删除原对话或撤回已发送的内容。条目会随备份迁移，恢复后默认关闭。

## 本机保存什么

正式版默认在 macOS 的 `~/Library/Application Support/SelfMe` 或 Windows 的 `%APPDATA%\SelfMe` 下保存数据。源码启动的应用和标有 DEV 的开发包共用同级的 `SelfMe-dev` 目录。设置 `SELFME_DATA_DIR` 后，以指定目录为准。两个版本仍可访问同一台电脑上的外部项目文件和 AI 工具自身的配置。

- 本地数据库、界面存储和文件目录中可能有对话、草稿、任务记录、命令输出、项目记忆、能力配置、附件、独立对话工作目录和浏览资料。部分工具输出可能包含原始内容。
- SelfMe 可能在本机数据目录中为专家创建项目文件的独立工作副本。改动成功合入项目后，SelfMe 会尝试清理副本。未合入时，副本可能留在本机。
- SelfMe 通过 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) 保护自己保存的连接器凭据和觉醒 API 密钥。这项保护只覆盖凭据存储。对话、附件、备份和你手动粘贴的内容不因此加密。
- CLI 自己的账号、历史和配置由对应工具管理。外部项目目录仍由你管理。在 SelfMe 中结束任务不会撤销已经完成的文件写入或外部操作。

## 收回访问权限

- 结束觉醒后，在「设置 → 觉醒」移除本机保存的密钥。若要使密钥失效，请在 OpenAI 项目中撤销。
- 在连接器中断开 GitHub 会清除本机登录，断开腾讯文档会清除本机保存的令牌。需要撤销远端授权时，请在对应服务中检查应用授权、仓库访问范围或令牌。
- 对话里的权限设置会影响参与这段对话的 SelfMe 和专家。若要收回操作系统授予的窗口访问权限，请前往系统设置。CLI 自己保存的账号或授权由对应工具管理。

## 删除与备份

删除对话会将它从列表移除。当前版本在数据库中保留删除标记和相关记录，已确认的项目约定、本地文件和其他服务中的副本也可能继续存在。归档、删除对话和卸载应用都不能作为安全擦除手段。

**导出的备份未加密，请把它当作私人资料保管。** 备份包含数据库快照、草稿、偏好、应用保存的附件、独立对话工作目录和自定义能力文件。数据库可能包括已从列表删除的记录。外部项目目录需要单独迁移，备份里仍可能有路径、引用片段和任务结果。

专家的独立工作副本不随备份导出。迁移前，请另存想保留的未合入改动。

备份会排除 SelfMe 管理的连接器凭据文件、觉醒 API 密钥文件、独立浏览器资料和本机安装的 CLI，并清理设备相关的授权引用。写进对话、附件、工具输出或工作目录的密钥仍可能随内容导出。恢复前请核对备份来源，恢复时应用会在本机保留原数据以便回退。

## 反馈问题时

请优先提供系统、版本、复现步骤和必要的错误片段。诊断显示会尝试隐藏常见凭据格式，无法识别所有自定义格式。发出截图或记录前，请检查姓名、路径、网址参数、密钥和私人内容。请勿把完整数据库、备份或登录配置附在公开 Issue 中。

## English

[External access](#what-can-leave-your-computer) · [Local storage](#what-stays-on-disk) · [Revoking access](#revoking-access) · [Backups](#deletion-and-backups)

SelfMe stores projects and conversations on your computer and uses the local AI tools you choose for chat tasks. When you start Awaken, SelfMe connects directly to OpenAI. **Local tools can send task content to external services.** Before sharing sensitive material, check the account, model, service endpoint and permissions for each tool.

### What can leave your computer

| Activity                        | What may be shared and with whom                                                                                                                                                                                                                                                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chats, experts, and workbenches | Participating CLIs and their configured model providers, gateways, and extensions can receive requests, materials, relevant history, project context, tool results, and necessary working directory details.                                                                                                                                 |
| Memory, outlines, and reviews   | When enabled, local tools and their services can review existing material or check results while the app is idle. Continuous improvement and other background work can incur model charges even without a new message.                                                                                                                       |
| Search and browsing             | Search providers and websites receive queries, URLs, requests, or interactions. Retrieved content may enter the context used by tools handling the task.                                                                                                                                                                                     |
| Connectors                      | GitHub, Tencent Docs, or an MCP service you added may receive authorization requests, queries, selected content, and writes you allow. A connection check can request a list of tools.                                                                                                                                                       |
| Computer use                    | Screenshots, accessible controls, and action results from authorized windows can enter the context used by the tools and services handling the task.                                                                                                                                                                                         |
| Updates                         | Official direct-download builds check selfme.ai for release information on launch. When you request a download or opt in to automatic downloads, SelfMe fetches the installer for your OS and architecture from GitHub and its file delivery services. Tool distributors may receive version checks, download requests and platform details. |

Experts can use different tools. Each tool has its own execution model, privacy settings and permissions. Check which windows, files and accounts you are granting access to before enabling browser access, computer use or third-party extensions. A CLI's own settings also apply when it invokes its native capabilities.

**Voice input** transcribes speech locally into a draft. Once sent, the text is handled like any other message.

#### Awaken

Awaken uses a separate OpenAI API key. A connection test sends a preset question and opens a live session without capturing audio or video. Both testing and using Awaken can incur [API charges](https://developers.openai.com/api/docs/guides/voice-latency-cost?api=live).

**When you start Awaken, OpenAI receives your voice, the text you send and the entire display with the Awaken icon.** Other apps, notifications and desktop content may be visible. Hide sensitive content first. If the icon moves to another display, sharing follows it.

To carry out a request, SelfMe also sends a current screenshot, the names of the foreground app and visible app icons, recent conversation context and a summary of actions. The action pace setting stays on your device. Follow-up requests include the current task, completed steps and your replies. If the window and focus stay the same during a task, Awaken may reference the preceding visual response on the same connection and include a new screenshot. It does not carry that response ID over to another task. When you explicitly ask Awaken to find a project or conversation in SelfMe, the screenshot may include chat content visible in the main window.

**Screen sharing continues when you mute the microphone.** Muting stops audio capture and releases the device. When Awaken hands a step back to you, it suspends audio, video and input. It checks the screen again when you resume. If the voice connection drops and cannot recover, Awaken stops the current action. You can keep typing or click the microphone to reconnect. Reconnecting does not replay the last request. Ending Awaken closes the connection and clears the temporary session history. Text you insert into a SelfMe conversation stays in the composer until you send it.

To return to a window you were just using, Awaken remembers up to six recently observed windows in memory for up to three minutes after each was last seen. When handling a request, it may send OpenAI the visible tab titles and selection state in the current window, as well as app names, visible tab titles and editing status from recent windows. Native window and control identifiers stay on your device. Pausing or ending Awaken clears this history. When transferring short values between windows, Awaken can compare the model’s reading with visible static text on your device. This check does not read your clipboard.

In other apps, typing and sending are separate actions. So you can follow up with “send it,” Awaken keeps the message it just typed, conversation identifiers and, when needed, a narrow image of the input area in local memory for up to 60 seconds. Stopping the action, pausing or ending Awaken clears this verification data. Only when you explicitly ask Awaken to send a message does it check the conversation title and the text it just entered, then attempt to send once. This applies to contacts, group chats and AI assistants. Awaken does not resend a message when delivery is uncertain. The recipient service handles the message under its own terms. When opening an app, Awaken can follow an app-specific entrance to its main screen. You can also explicitly ask it to click the entry button for the current profile.

When a dialog appears, Awaken can select the option you specified. For example, you can say “Close this tab without saving.” If you haven’t said whether to save, Awaken asks and keeps listening for your answer. To check the choice, it may send the same screen, your current instruction and the relevant exchange to OpenAI again. Window and button identifiers used for this check stay on your device. A prior choice does not carry over to a different dialog or target. You still need to enter credentials, verify your identity or interact with protected system screens yourself.

Awaken works silently by default. Explicit readouts use an on-device voice. To diagnose interruptions, the local file `diagnostics/awaken.jsonl` records only timestamps, action types, result codes and elapsed time. It excludes audio, transcripts, screenshots, app names, coordinates and keys. The next entry replaces the file once it reaches 128 KiB or after 7 days of inactivity.

**Development builds only.** When running from source or using SelfMe Dev, an active Awaken desktop session also writes a local troubleshooting journal to `SelfMe-dev/diagnostics/awaken-dev/`. It includes submitted text, final speech transcripts, the current request used for planning, app names, session-local window and tab numbers, action types, outcomes, timings and on-screen replies. It omits raw recordings, screen images, clipboard contents, tab titles and connection credentials. Common secrets are masked on a best-effort basis. The text is stored unencrypted and can still contain personal information. Review it before sharing. SelfMe Dev keeps up to 16 files of 512 KiB each and removes files at least 24 hours old on startup and hourly while running. This journal is excluded from public builds.

#### Browsing and personal memory

SelfMe-managed browser actions use a separate browser profile. In-app web previews have their own session. Pages opened externally use the selected browser's environment.

Personal memory is off by default. When enabled, relevant preferences can travel across projects and conversations to the current AI tool and its services. Automatic mode also allows SelfMe to learn preferences from future conversations. Review, edit, delete or disable memories in **Settings → General → Personal memory**. Deleting a memory leaves the original chat and previously shared content intact. Backups include saved entries and restore them with personal memory off.

### What stays on disk

The release app stores data in `~/Library/Application Support/SelfMe` on macOS or `%APPDATA%\SelfMe` on Windows by default. Source runs and builds marked DEV share the sibling `SelfMe-dev` directory. Setting `SELFME_DATA_DIR` overrides the default location. Both editions can still access the same external project files and AI tools’ own configuration on the computer.

- The database, interface storage and local folders may contain conversations, drafts, task records, command output, project memory, capability settings, attachments, working directories for standalone conversations and browser data. Some tool results include raw content.
- SelfMe may create a separate working copy of project files for an expert in its local data folder. After a successful merge, SelfMe tries to remove the copy. If changes remain unmerged, the copy may stay on disk.
- SelfMe uses [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) for the connector credentials and Awaken API key it stores. This protection covers those credentials only. It does not encrypt conversations, attachments, backups or anything you paste into a message.
- Each CLI manages its own account, history and configuration. You manage external project folders. Stopping a task leaves completed file writes and external actions in place.

### Revoking access

- After ending Awaken, remove its saved key in Settings → Awaken. To invalidate the key, revoke it in your OpenAI project.
- Disconnecting GitHub clears the sign-in on this device. Disconnecting Tencent Docs clears the stored token on this device. To revoke remote access, review app grants, repository access, or tokens with the service.
- Conversation permissions apply to SelfMe and the experts in that conversation. Review window access in your operating system settings. Manage accounts and grants stored by a CLI in that tool.

### Deletion and backups

Deleting a conversation removes it from the list. This version keeps a deletion marker and related records in the database. Confirmed project decisions, local files and copies held by other services may remain. Archiving, deleting a conversation or uninstalling the app does not securely erase this data.

**Exported backups are unencrypted. Keep them private.** They include a database snapshot, drafts, preferences, app-managed attachments, standalone conversation working directories and custom capability files. The database may contain records removed from the conversation list. Move external project folders separately. Their paths, excerpts and task results may still be in the backup.

The backup does not include experts’ separate working copies. Before moving to another computer, save a separate copy of any unmerged changes you want to keep.

Backups exclude SelfMe-managed connector credential files, the Awaken API key file, separate browser profiles and locally installed CLIs. SelfMe also clears device-specific authorization references from the export. Secrets in messages, attachments, tool output or working files can still be included. Check the source of a backup before restoring it. SelfMe keeps the previous data locally so you can roll back.

### Reporting a problem

Include your operating system, app version, steps to reproduce the issue and only the necessary error excerpts. Diagnostics try to hide common credential formats but can miss custom ones. Check screenshots and logs for names, file paths, URL parameters, keys and private content before sharing. Keep complete databases, backups and sign-in settings out of public issues.
