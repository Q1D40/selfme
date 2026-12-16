# 许可与第三方资源 · Licenses and third-party materials

SelfMe 的原创代码、文档、自有技能与专家指令、工作流和示例内容采用 [MIT 许可证](./LICENSE)。[SelfMe 品牌](./TRADEMARK.md)、第三方软件、字体、模型与标志各有适用规则。分发修改版时，请保留相应的许可、署名和声明。

The [MIT License](./LICENSE) covers SelfMe's original code and documentation, including original skill and expert instructions, workflows and sample content. [SelfMe branding](./TRADEMARK.md) and third-party software, fonts, models and marks are covered separately. Keep the applicable licenses, credits and notices with redistributions.

## 在哪里查看 · Where to find notices

以下路径以 macOS 应用包的 `Contents/Resources/` 或 Windows 安装目录的 `resources/` 为起点。声明按构建时实际包含的依赖生成。

Paths below are relative to `Contents/Resources/` on macOS and `resources/` on Windows. Dependency notices are generated for the components included in the build.

用文本编辑器打开 `THIRD_PARTY_NOTICES.txt`，搜索组件名即可查阅许可原文。PDF 预览资源和 Ghidra 组件的声明也收录在这个文件中。

Open `THIRD_PARTY_NOTICES.txt` in a text editor and search by component name. This file also includes the notices for PDF preview assets and the Ghidra components.

### JavaScript、[Highlight.js](https://github.com/highlightjs/highlight.js)、[Lucide](https://lucide.dev/license)

`THIRD_PARTY_NOTICES.txt` · 包含运行依赖和打入界面的库。Covers runtime packages and libraries bundled into the UI.

### [Electron](https://github.com/electron/electron)、Chromium

`LICENSE.electron.txt`、`LICENSES.chromium.html` · Windows 上位于主程序旁。On Windows, look beside the executable.

### [PDF.js](https://github.com/mozilla/pdf.js)

`app.asar` → `dist/renderer/pdf-preview/` · 字符映射、色彩配置、标准字体及 WebAssembly 各目录下的许可。See the licenses alongside character maps, color profiles, standard fonts and WebAssembly modules.

### [Sherpa-ONNX](https://github.com/k2-fsa/sherpa-onnx)、[X-ASR](https://huggingface.co/GilgameshWind/X-ASR-zh-en)、[ONNX Runtime](https://github.com/microsoft/onnxruntime)

`voice-input/NOTICE.txt` · 源码仓库中见 `resources/voice-input-notices.txt`。In the source tree, see `resources/voice-input-notices.txt`.

### .NET、Windows Desktop、Windows SDK

Windows · `computer-use/THIRD_PARTY_NOTICES.txt` · [SDK 条款 · SDK terms](https://aka.ms/WinSDKLicenseURL) · [再分发清单 · Redistributable files](https://learn.microsoft.com/en-us/legal/windows-sdk/redist#microsoftwindowssdknetref)

### [Ghidra](https://github.com/NationalSecurityAgency/ghidra)

macOS · `LICENSE.txt`、`NOTICE.txt`

**Ghidra 组件目录 · Ghidra component directory on macOS**

`app.asar.unpacked/dist/capabilities/plugins/software-engineering/rea/macos/`

## 本机工具与服务 · Local tools and services

应用随附 Claude Agent SDK 的 JavaScript 部分，调用用户本机安装的 Claude Code。请查阅 [SDK 许可](https://github.com/anthropics/claude-agent-sdk-typescript#license)和[服务与认证条款](https://code.claude.com/docs/en/legal-and-compliance)。单独安装或按需下载的工具、插件、模型与远程服务适用各自的条款。数据流向见[隐私说明](./PRIVACY.md)。

The app includes the JavaScript portion of the Claude Agent SDK and runs a locally installed copy of Claude Code. See the [SDK license](https://github.com/anthropics/claude-agent-sdk-typescript#license) and [terms for use and authentication](https://code.claude.com/docs/en/legal-and-compliance). Separately installed or downloaded tools, extensions, models and external services have their own terms. See [privacy and data handling](./PRIVACY.md).

## 示例与标识 · Samples and marks

项目首页配图（`.github/images/`）中的 SelfMe 标识适用[品牌规则](./TRADEMARK.md)。工具和连接器标识仅用于说明集成。

The [brand policy](./TRADEMARK.md#english) applies to SelfMe marks in the README images (`.github/images/`). Tool and connector marks identify integrations.

- 中文示例 PDF 嵌入 [Noto Sans SC](https://github.com/google/fonts/tree/main/ofl/notosanssc) 字形子集。SIL Open Font License 1.1 原文见源码中的 `resources/noto-sans-sc-OFL.txt` 或安装包内的 `THIRD_PARTY_NOTICES.txt`。The Chinese PDF samples embed subsets of Noto Sans SC. The SIL Open Font License 1.1 is included in `resources/noto-sans-sc-OFL.txt` in the source tree and `THIRD_PARTY_NOTICES.txt` in the app.
- SelfMe 标识包括 `packaging/icon.icns`、`packaging/icon.ico`、`resources/brand/` 下的应用与托盘图标、`logo.svg` 和界面内嵌标志。These app and tray icons and embedded SelfMe logos follow the [brand policy](./TRADEMARK.md).
- `resources/brand/codex.png` 与 `resources/ai-tools/` 中的图像用于识别 Codex、Claude Code、Antigravity CLI、Grok Build、Qwen Code、Kimi Code、MiniMax Code 和 DeepSeek Harness。`resources/images/connectors/sources.json` 记录 GitHub 和腾讯文档图标来源。相关标志属于各自权利人。The tool and connector marks identify integrations. They belong to their respective owners. Check each owner's terms before using or redistributing their marks.
