# 参与 SelfMe · Contributing

[English](#english) · [项目介绍](./README.zh-CN.md) · [安全反馈](./SECURITY.md)

一份可以复现的问题、一处更容易理解的翻译、一个能防止问题再现的测试，都可以成为第一次贡献。

## 从哪里开始

- **遇到问题。** 先[搜索已有 Issue](https://github.com/Q1D40/selfme/issues)。如果还没有人报告，请[写下复现步骤](https://github.com/Q1D40/selfme/issues/new?template=bug.yml)，说明你要完成的事、预期和实际表现。数据泄露、越权或可疑更新请[私下反馈](./SECURITY.md)。
- **有明确的改法。** 范围清楚的修复、翻译、文档和测试可以直接提交 PR。已有 Issue 时请附链接。
- **准备改变工作方式。** 新能力、交互流程变化、权限扩大、数据迁移或新依赖，请先[提出建议](https://github.com/Q1D40/selfme/issues/new?template=proposal.yml)。一段操作前后的对比往往最有帮助。说明用户将少记住什么、能核对什么、在哪里可以纠正方向。

## 找到改动位置

| 要改的行为         | 从这里读起                                                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 对话、设置和预览   | [界面](./apps/studio/src/) · [英文文案](./packages/contracts/src/locales/en.json)                                                                              |
| 本机窗口和进程通信 | [桌面宿主](./apps/desktop/src/) · [共享接口](./packages/contracts/src/)                                                                                        |
| 任务、权限与工具   | [运行时](./packages/engine/src/runtime.ts) · [工具路由](./packages/engine/src/agent-client.ts) · [权限测试](./tests/approval-lifecycle.test.ts)                |
| 技能、专家与工作台 | [内置资源](./resources/capabilities/) · [专家](./packages/contracts/src/agent-roles.ts) · [工作台](./packages/contracts/src/professional-workbench-catalog.ts) |
| 项目背景与接续     | [项目背景](./packages/engine/src/project-context.ts) · [跨对话测试](./tests/project-context.test.ts) · [任务接续测试](./tests/continuity-runtime.test.ts)      |

## 在本机验证

使用 Git、Node.js 24.11 或更高版本和 npm。自动检查使用 Node.js 26。macOS 构建需要 Xcode 命令行工具。构建 Windows 本机组件请安装最新版 .NET 10 SDK。打包脚本会检查实际随包的 .NET 10 运行库版本，最低为 10.0.16。首次构建会下载并校验语音组件和模型。

在仓库根目录运行下列命令。自动化测试使用本地样例，无需真实 AI 账号和私人项目。

```sh
npm ci
npm run check
```

`npm run check` 检查格式和发行声明，构建应用并执行测试。构建包含类型、界面一致性和产物校验。开发时使用 `npm run dev`。需要单独复现一个问题时，可以指定测试文件。

```sh
node --import tsx --test tests/continuity-runtime.test.ts
node --import tsx --test tests/bilingual-content.test.ts
```

优先使用临时目录和虚构数据。部分 `smoke` 脚本会启动本机应用或调用已登录的 AI 工具，可能消耗额度。运行前请先阅读对应脚本。

## 验证桌面安装包

- 在 macOS 上用 `npm run package:mac` 生成两个本地应用目录。用 `npm run package:win` 生成两个 Windows 目录。需要两个平台时，用安装了 .NET 10 SDK 的 Mac 运行 `npm run package:all`。本地应用位于 `release/mac-{arm64,x64}` 和 `release/win-{arm64,x64}`。替换前请退出正在运行的开发包。
- `SelfMe Dev.app` 和 `SelfMe Dev.exe` 带有 DEV 角标。开发包与源码启动共用当前系统用户的 `SelfMe-dev` 目录。正式版保留 `SelfMe` 目录。旧开发包曾使用正式目录，新开发包不会自动搬移已有数据。切换前请查看[数据位置](./PRIVACY.md)并备份。
- 准备新版本时，先用 `npm version X.Y.Z --no-git-tag-version` 将 `package.json` 和 `package-lock.json` 更新为目标版本。退出 SelfMe Dev 后，在上述 Mac 上运行 `npm run release:prepare`，从同一份源码构建四份开发包和四份候选安装包并预检。仅检查候选包的独立工作目录无需开发包。
- 用 `npm run release:all` 生成两份 DMG 和两份 EXE。也可以在同一份源码上分别执行 `release:mac` 和 `release:win`，再执行 `release:stage`。运行 `npm run release:check` 复查版本、架构、文件和摘要。候选包位于 `release/candidates/<版本>/installers/`，包含 `SHA256SUMS`。命令只生成本地文件。
- macOS 候选包使用临时签名，未经公证。Windows 候选包未签名。请在可用设备上检查首次安装、升级与权限保留。在发行说明中分别记录系统要求和实际验证范围，注明原生、虚拟机或兼容运行。
- 构建候选包后，在 Mac 上运行 `npm run smoke:release-update`，用临时旧版、测试签名和真实 DMG 在隔离目录验证升级。用 `npm run smoke:shell` 检查本机架构的 DMG。要检查另一份安装包，运行 `npm run smoke:shell -- /path/to/SelfMe.dmg`。界面检查无需安装或登录 AI 工具，不会发起模型任务。单独运行 `npm run smoke:package` 会向本机配置的 AI 工具发送测试任务，可能产生费用。
- [release.json](./release.json) 的 `minimumSystem` 声明支持的最低系统版本。调整时核对 Electron、本机组件、运行库和系统支持周期。`macos`、`windows` 使用数字字符串，官网从发行标签读取。旧版本系统或其他架构上的兼容性问题可通过 [Issues](https://github.com/Q1D40/selfme/issues) 反馈，请附系统版本、芯片和安装包名称。
- 直接分发版本使用 Ed25519 验证更新。独立发行者首次构建前，运行 `npm run release:keygen -- /private/new-directory` 在仓库外创建密钥，将公钥填入 `release.json` 的 `updateKey` 并更改发行仓库。离线备份私钥，不要提交或分发私钥。已安装的客户端只信任构建时内置的公钥。
- 发布前运行 `npm run release:preflight`。这项只读检查也会核对当前目录中已有开发包的版本和源码摘要。过期时按提示重新打包并复查。检查通过后，从这份源码创建与 `package.json` 版本一致的 `vX.Y.Z` 标签。将四份安装包和原始 `SHA256SUMS` 一起上传到同一份草稿，核对后再发布为最新正式版。应用和官网都会核对整组附件。
- 在安装包和说明定稿后，运行 `npm run release:sign -- /private/key-directory /path/to/notes.md`。说明先写 `## 简体中文`，再写 `## English`。各节首段为短摘要，使用三级标题分组。仅在发布页显示的安装说明放在每种语言的 `<!-- selfme-details -->` 之后。将候选目录的 `signed-notes.md` 原样用作 GitHub 发布正文，保留首行签名，勿将它作为第六个附件上传。发布后不要更换附件或编辑正文。

## 根据改动选择验证范围

- **觉醒**　无需密钥即可用 `node --import tsx --test tests/awaken.test.ts` 检查会话流程。涉及真实屏幕和语音时，使用临时资料并收起敏感窗口。说明系统、输入方式、显示器数量和实际验证范围，区分模拟检查与可能计费的真实 API 调用。
- **界面与文案**　检查中英文、深浅色、窄窗口和键盘操作。截图先遮盖个人信息。纯文档修改时，复查相关链接、命令和排版即可。
- **工具与协作**　涉及共用规则时，用本地协议样例覆盖所有适用的 CLI。说明哪些工具实际运行过，哪些使用模拟输入，哪些还没测。
- **任务与数据**　补测拒绝、取消、失败和重试。检查暂停后恢复是否重复写入，审批是否仍然对应原来的任务、专家和目标。
- **内置内容**　对照两种语言下的指令、权限和样例，检查创建副本后的行为。保留脚本、工具标识和用户输入原文。[双语内容测试](./tests/bilingual-content.test.ts)可以帮助发现配对问题。

## 提交前

一次 PR 解决一个问题。说明用户看得见的变化、验证结果和限制。修复问题时请补充回归测试，面向用户的变化记入[更新记录](./CHANGELOG.md)的「尚未发布」。使用 AI 辅助时，请自行核对改动和结果。

只提交你有权贡献的内容。原创贡献按[项目 MIT 许可](./LICENSE)提供。引入第三方代码、图标、模型或示例时，请说明来源和许可，保留相应声明。另见[品牌规则](./TRADEMARK.md)和[第三方资源](./THIRD_PARTY.md)。

## English

[Project overview](./README.md) · [Security policy](./SECURITY.md#english)

A reproducible issue, a clearer translation, or a regression test makes a good first contribution.

### Choose a starting point

- **Report a problem.** [Search existing issues](https://github.com/Q1D40/selfme/issues) first. In a [bug report](https://github.com/Q1D40/selfme/issues/new?template=bug.yml), describe your goal, steps, and expected and actual behavior. Report data exposure, unauthorized actions, and suspicious updates [privately](./SECURITY.md#english).
- **Submit a focused fix.** Open a PR directly for a small fix, translation, documentation update, or test. Link the existing issue when available.
- **Propose a change.** [Discuss](https://github.com/Q1D40/selfme/issues/new?template=proposal.yml) new capabilities, workflow changes, wider permissions, data migrations, or new dependencies first. Show the before and after. What can people stop keeping track of? What can they verify? How can they correct the course?

### Find the code

| Behavior                                 | Entry points                                                                                                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat, settings, previews                 | [Interface](./apps/studio/src/) · [English strings](./packages/contracts/src/locales/en.json)                                                                           |
| Native windows and process communication | [Desktop host](./apps/desktop/src/) · [Shared contracts](./packages/contracts/src/)                                                                                     |
| Tasks, permissions, and tools            | [Runtime](./packages/engine/src/runtime.ts) · [Tool routing](./packages/engine/src/agent-client.ts) · [Approval tests](./tests/approval-lifecycle.test.ts)              |
| Skills, experts, and workbenches         | [Resources](./resources/capabilities/) · [Experts](./packages/contracts/src/agent-roles.ts) · [Workbenches](./packages/contracts/src/professional-workbench-catalog.ts) |
| Project context and continuity           | [Project context](./packages/engine/src/project-context.ts) · [Context tests](./tests/project-context.test.ts) · [Continuity tests](./tests/continuity-runtime.test.ts) |

### Set up and test

Use Git, Node.js 24.11 or later, and npm. CI uses Node.js 26. Native builds need Xcode Command Line Tools on macOS. Install the latest .NET 10 SDK to build Windows components. Packaging checks the bundled .NET 10 runtime and requires at least 10.0.16. The first build downloads and verifies speech components and models.

Run the following commands in the repository root. The automated tests use fixtures and do not require a live AI account or private projects.

```sh
npm ci
npm run check
```

The check covers formatting, distribution notices, the build, and automated tests. The build checks types, UI consistency, and output files. Use `npm run dev` for interactive development. For a focused test, run the relevant file directly.

```sh
node --import tsx --test tests/continuity-runtime.test.ts
node --import tsx --test tests/bilingual-content.test.ts
```

Use a temporary project and synthetic data. Read individual `smoke` scripts before running them. Some launch local apps or use signed-in tools and may consume quota.

### Check desktop packages

- Use `npm run package:mac` on macOS or `npm run package:win` for Windows. Each builds two local app directories. Run `npm run package:all` on a Mac with the .NET 10 SDK for both platforms. Quit any running development build before replacing it in `release/mac-{arm64,x64}` or `release/win-{arm64,x64}`.
- Look for the DEV badge on `SelfMe Dev.app` or `SelfMe Dev.exe`. Development builds and source runs share the current OS user’s `SelfMe-dev` directory. Releases keep `SelfMe`. Older local packages used the release directory. New builds leave that data in place. Check the [storage locations](./PRIVACY.md) and back up your data before switching.
- When preparing a new version, first use `npm version X.Y.Z --no-git-tag-version` to update both `package.json` and `package-lock.json`. Quit SelfMe Dev, then run `npm run release:prepare` on the Mac described above to build and preflight four development builds and four candidate installers from the same source. A separate release checkout needs no development builds.
- Run `npm run release:all` to build two DMGs and two EXEs. Alternatively, run the `release:mac` and `release:win` scripts from the same source tree, then `release:stage`. Run `npm run release:check` to recheck the version, targets, files, and digests. Find the four installers and `SHA256SUMS` in `release/candidates/<version>/installers/`. These commands do not publish anything.
- The macOS candidates are ad hoc signed and unnotarized. The Windows installers are unsigned. Check first installation, upgrades, and permissions on available hardware. List system requirements and test coverage separately in the release notes. Identify native, virtualized, and translated runs.
- After a candidate build, `npm run smoke:release-update` on a Mac tests an isolated upgrade using a temporary key and the real candidate DMG. Run `npm run smoke:shell` to check the DMG for your architecture or `npm run smoke:shell -- /path/to/SelfMe.dmg` to select another build. This UI check requires no AI tool or account and starts no model tasks. Running `npm run smoke:package` on its own sends a test task to your configured AI tool and may incur charges.
- `minimumSystem` in [release.json](./release.json) declares the oldest supported OS versions. Review Electron, native components, runtimes, and OS lifecycles before changing them. The website reads the numeric strings `macos` and `windows` from the release tag. For compatibility reports on [Issues](https://github.com/Q1D40/selfme/issues), include the OS version, processor, and installer filename.
- Direct releases verify updates with Ed25519. Before distributing a fork, run `npm run release:keygen -- /private/new-directory` once to generate keys outside the checkout, pin the public key as `updateKey` in `release.json` and set your own repository. Keep an offline backup of the private key. Never commit or distribute it. Installed apps only trust their embedded key.
- Run `npm run release:preflight` before publication. This read-only check also verifies the version and source digest of any development builds in this checkout. If any are stale, follow the rebuild instructions and repeat the check. Tag the verified source as `vX.Y.Z` matching `package.json`. Attach all four installers and the original `SHA256SUMS` to one draft. Verify the draft before marking it as the latest stable release. Both the app and the website check the full set.
- After final review, run `npm run release:sign -- /private/key-directory /path/to/notes.md`. Start with `## 简体中文`, followed by `## English`. Begin each language with a short summary, group changes under third-level headings and put GitHub-only installation instructions after `<!-- selfme-details -->` in each language. Use the candidate’s `signed-notes.md` unchanged as the release body, including its signature comment. Keep the five existing assets. Do not replace files or edit notes after publication.

### Match the checks to your change

- **Awaken.** Run `node --import tsx --test tests/awaken.test.ts` to exercise the session lifecycle without a key. For screen and voice checks, use sample data and hide private windows. Report the OS, input method, displays and what you verified. Distinguish simulated checks from live API calls that can incur charges.
- **UI and copy.** Check both languages, light and dark themes, narrow windows, and keyboard navigation. Redact screenshots. For documentation alone, check the affected links, commands, and rendering.
- **Tools and collaboration.** Cover shared behavior across applicable CLIs with local fixtures. Distinguish live runs from simulated input and list what remains untested.
- **Tasks and data.** Cover refusal, cancellation, failure, and retry. Check that resuming doesn't repeat a write and that approval still applies to the original task, expert, and target.
- **Built-in content.** Compare instructions, permissions, example evidence, and the behavior of copies in both languages. Preserve scripts, tool identifiers, and user input. See the [bilingual content tests](./tests/bilingual-content.test.ts).

### Before submitting

Keep each PR focused on one problem. Describe the user impact, verification results, and limitations. Add regression coverage for fixes. Record user-facing changes under Unreleased in the [changelog](./CHANGELOG.md). Review any AI-assisted changes and verify the results yourself.

Contribute only material you have the right to share. Original contributions use the project's [MIT License](./LICENSE). Document the source and terms of third-party material and preserve the required notices. See the [brand policy](./TRADEMARK.md#english) and [third-party notices](./THIRD_PARTY.md).
