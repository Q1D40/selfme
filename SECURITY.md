# 安全反馈 · Security policy

[English](#english)

**请勿在公开 Issue、PR 或讨论中披露安全问题的细节。**

1. 打开[仓库安全页](https://github.com/Q1D40/selfme/security)。如果有 **Report a vulnerability**，请使用[私密报告](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-a-vulnerability/report-privately)。
2. 找不到这个按钮时，可以[只询问私密联系方式](https://github.com/Q1D40/selfme/issues/new?title=Private%20security%20contact&body=Please%20provide%20a%20private%20channel%20for%20a%20security%20report.)。这个请求是公开的，请保留预填文字，等维护者提供私密渠道后再发送细节。

请只用自己有权使用的环境和虚构数据验证。即便私下反馈，也请先移除密钥、登录令牌、个人信息和私人内容。意外公开凭据时，请尽快撤销或轮换。

## 哪些问题适合私下报告

如果你怀疑 SelfMe 超出了你授予的权限，请按安全问题处理。即使尚未确认影响范围，也可以先联系维护者。

| 涉及的边界           | 需要关注的情况                                                         |
| -------------------- | ---------------------------------------------------------------------- |
| 项目、对话与本机工具 | 一个项目的私有内容意外进入另一个项目，或审批范围被错误地沿用到其他任务 |
| 专家、扩展与连接器   | 身份、权限或凭据传给错误的工具，拒绝后仍发生写入                       |
| 浏览器与电脑操作     | 访问超出授权范围的浏览资料、窗口或控件，操作落到错误的目标             |
| 备份、诊断与更新     | 导出中出现本应排除的凭据、恢复时意外覆盖文件、更新来源异常             |

## 怎样说明影响

请在私密渠道中写明以下信息。只提供复现所需的最少材料。

- **环境**　SelfMe 版本或提交号、操作系统和涉及的工具版本。说明是安装包还是从源码运行。
- **范围**　你选中了哪个项目或窗口，参与任务的工具和专家获得了哪些权限，哪些操作被明确拒绝。
- **复现与影响**　用虚构数据描述最短步骤，区分已经观察到的结果和推测的影响。请勿上传数据库、备份、私人项目或完整会话。

如果问题发生在第三方工具中，请说明能否在 SelfMe 之外复现。不确定归属时可以直接私下报告，无需反复执行有风险的操作。

在本机运行的 CLI 可能调用外部服务，操作受各工具配置和用户授权影响。备份未加密。详见[数据与隐私说明](./PRIVACY.md)。普通故障和使用问题请参考[贡献指南](./CONTRIBUTING.md)。

## English

**Keep sensitive details out of public issues, pull requests and discussions.**

1. Open the [repository security page](https://github.com/Q1D40/selfme/security). If **Report a vulnerability** is available, [report privately](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-a-vulnerability/report-privately).
2. If the button is missing, [ask for a private contact](https://github.com/Q1D40/selfme/issues/new?title=Private%20security%20contact&body=Please%20provide%20a%20private%20channel%20for%20a%20security%20report.). This creates a public request. Keep the prefilled message and wait for a private channel before sending details.

Use authorized environments and synthetic data. Redact credentials, personal information and private material even in private reports. Revoke or rotate exposed credentials promptly.

### What to report privately

Report a suspected permission or data boundary violation even if the full impact is uncertain.

| Area                                     | Examples                                                                                                                    |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Projects, conversations, and local tools | Private material appears in another project, or an approval carries over to an unrelated task.                              |
| Experts, extensions, and connectors      | An identity or credential reaches the wrong tool, or a write proceeds after refusal.                                        |
| Browser and computer use                 | An action reaches a window, browser profile, or control outside the approved scope.                                         |
| Backups, diagnostics, and updates        | An excluded credential appears in an export, a restore overwrites unexpected files, or an update uses an unexpected source. |

### What to include

Provide only the material needed to reproduce the issue through the private channel.

- **Environment.** SelfMe version or commit, installed build or source run, OS, and relevant tool versions.
- **Scope.** Selected project or window, permissions granted to the tools and experts, and actions explicitly refused.
- **Reproduction and impact.** Give the shortest steps using synthetic data. Separate what you observed from possible impact. Omit full databases, backups, projects, and conversations.

For a third-party tool, mention whether you've seen the issue outside SelfMe. If ownership is unclear, report it privately without repeating a risky action.

Local tools may call external services under their own settings and your permissions. Exported backups are unencrypted. See [data and privacy](./PRIVACY.md#english). For routine bugs, follow the [contribution guide](./CONTRIBUTING.md#english).
