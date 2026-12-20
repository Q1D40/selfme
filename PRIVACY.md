# SelfMe 的数据与隐私 · Data and privacy

[English](#english) · [发送范围](#哪些内容可能离开电脑) · [本机存储](#本机保存什么) · [收回访问](#收回访问权限) · [删除与备份](#删除与备份)

SelfMe 在你的电脑上保存项目和对话，通过你选择的本机 AI 工具执行任务。**使用本机工具仍可能把任务内容发送给外部服务。** 发送敏感材料前，请确认工具使用的账号、模型、服务地址和授权范围。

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

SelfMe 的语音输入在本机识别，文字先进入草稿。发送后，文字按普通消息处理。SelfMe 管理的浏览器操作使用独立浏览资料，应用内网页预览也有单独的会话。外部打开的网页使用所选浏览器的环境。

个人记忆默认关闭。开启后，SelfMe 可将相关偏好带到其他项目和对话，当前 AI 工具及其服务可能收到这些内容。选择「自动学习」还允许从今后的对话中学习偏好。你可以在「设置 → 通用 → 个人记忆」查看、修改、删除或关闭。删除记忆不会删除原对话或撤回已发送的内容。条目会随备份迁移，恢复后默认关闭。

## 本机保存什么

正式版默认在 macOS 的 `~/Library/Application Support/SelfMe` 或 Windows 的 `%APPDATA%\SelfMe` 下保存数据。源码启动的应用和标有 DEV 的开发包共用同级的 `SelfMe-dev` 目录。设置 `SELFME_DATA_DIR` 后，以指定目录为准。两个版本仍可访问同一台电脑上的外部项目文件和 AI 工具自身的配置。

- 本地数据库、界面存储和文件目录中可能有对话、草稿、任务记录、命令输出、项目记忆、能力配置、附件、独立对话工作目录和浏览资料。部分工具输出可能包含原始内容。
- SelfMe 通过 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) 保护自己保存的连接器凭据。这项保护只覆盖凭据存储。对话、附件、备份和你手动粘贴的内容不因此加密。
- CLI 自己的账号、历史和配置由对应工具管理。外部项目目录仍由你管理。在 SelfMe 中结束任务不会撤销已经完成的文件写入或外部操作。

## 收回访问权限

- 在连接器中断开 GitHub 会清除本机登录，断开腾讯文档会清除本机保存的令牌。需要撤销远端授权时，请在对应服务中检查应用授权、仓库访问范围或令牌。
- 对话里的权限设置会影响参与这段对话的 SelfMe 和专家。若要收回操作系统授予的窗口访问权限，请前往系统设置。CLI 自己保存的账号或授权由对应工具管理。

## 删除与备份

删除对话会将它从列表移除。当前版本在数据库中保留删除标记和相关记录，已确认的项目约定、本地文件和其他服务中的副本也可能继续存在。归档、删除对话和卸载应用都不能作为安全擦除手段。

**导出的备份未加密，请把它当作私人资料保管。** 备份包含数据库快照、草稿、偏好、应用保存的附件、独立对话工作目录和自定义能力文件。数据库可能包括已从列表删除的记录。外部项目目录需要单独迁移，备份里仍可能有路径、引用片段和任务结果。

备份会排除 SelfMe 管理的连接器凭据文件、独立浏览器资料和本机安装的 CLI，并清理设备相关的授权引用。写进对话、附件、工具输出或工作目录的密钥仍可能随内容导出。恢复前请核对备份来源，恢复时应用会在本机保留原数据以便回退。

## 反馈问题时

请优先提供系统、版本、复现步骤和必要的错误片段。诊断显示会尝试隐藏常见凭据格式，无法识别所有自定义格式。发出截图或记录前，请检查姓名、路径、网址参数、密钥和私人内容。请勿把完整数据库、备份或登录配置附在公开 Issue 中。

## English

[External access](#what-can-leave-your-computer) · [Local storage](#what-stays-on-disk) · [Revoking access](#revoking-access) · [Backups](#deletion-and-backups)

SelfMe stores projects and conversations on your computer and runs tasks through the local AI tools you choose. **Local tools can send task content to external services.** Before sharing sensitive material, check the account, model, service endpoint and permissions for each tool.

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

SelfMe transcribes speech on your computer and puts the text in a draft. Once sent, it is handled like any other message. SelfMe-managed browser actions use a separate browser profile. In-app web previews have their own session. Pages opened externally use the selected browser's environment.

Personal memory is off by default. When enabled, relevant preferences can travel across projects and conversations to the current AI tool and its services. Automatic mode also allows SelfMe to learn preferences from future conversations. Review, edit, delete or disable memories in **Settings → General → Personal memory**. Deleting a memory leaves the original chat and previously shared content intact. Backups include saved entries and restore them with personal memory off.

### What stays on disk

The release app stores data in `~/Library/Application Support/SelfMe` on macOS or `%APPDATA%\SelfMe` on Windows by default. Source runs and builds marked DEV share the sibling `SelfMe-dev` directory. Setting `SELFME_DATA_DIR` overrides the default location. Both editions can still access the same external project files and AI tools’ own configuration on the computer.

- The database, interface storage and local folders may contain conversations, drafts, task records, command output, project memory, capability settings, attachments, working directories for standalone conversations and browser data. Some tool results include raw content.
- SelfMe uses [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) for the connector credentials it stores. This protection covers those credentials only. It does not encrypt conversations, attachments, backups or anything you paste into a message.
- Each CLI manages its own account, history and configuration. You manage external project folders. Stopping a task leaves completed file writes and external actions in place.

### Revoking access

- Disconnecting GitHub clears the sign-in on this device. Disconnecting Tencent Docs clears the stored token on this device. To revoke remote access, review app grants, repository access, or tokens with the service.
- Conversation permissions apply to SelfMe and the experts in that conversation. Review window access in your operating system settings. Manage accounts and grants stored by a CLI in that tool.

### Deletion and backups

Deleting a conversation removes it from the list. This version keeps a deletion marker and related records in the database. Confirmed project decisions, local files and copies held by other services may remain. Archiving, deleting a conversation or uninstalling the app does not securely erase this data.

**Exported backups are unencrypted. Keep them private.** They include a database snapshot, drafts, preferences, app-managed attachments, standalone conversation working directories and custom capability files. The database may contain records removed from the conversation list. Move external project folders separately. Their paths, excerpts and task results may still be in the backup.

Backups exclude SelfMe-managed connector credential files, separate browser profiles and locally installed CLIs. SelfMe also clears device-specific authorization references from the export. Secrets in messages, attachments, tool output or working files can still be included. Check the source of a backup before restoring it. SelfMe keeps the previous data locally so you can roll back.

### Reporting a problem

Include your operating system, app version, steps to reproduce the issue and only the necessary error excerpts. Diagnostics try to hide common credential formats but can miss custom ones. Check screenshots and logs for names, file paths, URL parameters, keys and private content before sharing. Keep complete databases, backups and sign-in settings out of public issues.
