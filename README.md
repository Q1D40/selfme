<h1 align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/wordmark-dark.webp">
  <img src="./.github/images/wordmark-light.webp" width="210" alt="SelfMe">
</picture>
</h1>

<p align="center">
  <strong>Stay in step with your AI agents.</strong><br>
  An open-source desktop AI agent for macOS and Windows with support for Codex, Claude Code, and more.
</p>

<p align="center">
  <a href="./README.zh-CN.md" lang="zh-CN">中文</a> · <a href="https://selfme.ai/en/#get"><strong>Download</strong></a> · <a href="#get-started">Get started</a> · <a href="https://selfme.ai/en/docs/">Docs</a> · <a href="https://github.com/Q1D40/selfme/releases">Releases</a>
</p>

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/desktop-en-dark.webp">
  <img src="./.github/images/desktop-en-light.webp" width="100%" alt="The SelfMe desktop app shows related conversations on the left, regression test results and two earlier decisions in the center, and a TypeScript diff on the right.">
</picture><br>
<em>Reviewing SelfMe’s task scheduler. The diff is from this repository. The conversation is a demo.</em>
</p>

Your agent just changed dozens of files. **Did it honor the decision you made three conversations ago?**

Ask SelfMe directly. In the example above, it brings back two decisions about ending tasks and keeping queued work. It explains which behaviors the change preserves and flags a gap in the local tests. You can decide whether to run the integration tests with live accounts.

## Carry decisions across conversations

Design, implementation, and review can happen in separate conversations. SelfMe selects relevant context from earlier work in the same project, so you have less to repeat. If you wonder why a decision applies here, **Reply context** takes you back to the original exchange.

When a question comes up mid-task, ask SelfMe to save it for later. Open **To discuss** to find the original message. The history shows which questions you settled, which decisions still need work, and which changes have been implemented.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/history-en-dark.webp">
  <img src="./.github/images/history-en-light.webp" width="100%" alt="Reply context shows confirmed decisions alongside the original quotes. The To discuss panel separates open questions from discussion history.">
</picture>
</p>

SelfMe can compact earlier parts of long conversations. **Project memory** keeps lessons for future tasks with their sources and the conditions under which they apply. Turn on **Automatic dreaming** to consolidate new material and merge duplicate records while the app is idle.

## Let the agent work and steer when you need to

- **Change direction.** Send a message while the agent works. Leave a separate request in the queue or choose **Add to current task** to steer the work in progress. Timing depends on the tool. You can pause and resume, or end the task to stop further actions. Files already written stay in place.
- **Try the result.** Preview web pages, PDFs, Word documents, and images in the app. Ask the agent to exercise a flow in a browser or an authorized desktop window. Available actions depend on your tools, environment, and permissions.
- **Look closer.** If a result surprises you, open the relevant file and its diff alongside the conversation. The action history shows the file operations, commands, and approvals the tool reported.

### Pick up where you left off

The **project outline** brings work from different conversations and files together by feature. You can see what a feature does, what else it affects, and what still needs testing, even if you don’t know the codebase.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/outline-en-dark.webp">
  <img src="./.github/images/outline-en-light.webp" width="100%" alt="The outline entry for pausing and ending tasks shows usage, limits, related features, three checks, and actions to explain, check, or discuss the feature.">
</picture>
</p>

Bring an entry into a conversation to ask for an explanation, run a check, or discuss a change. Available actions depend on the records and files at hand. The outline can also organize a document by section or turn a series of unrelated tasks into a recap.

### Recheck delivered work as it changes

With **Continuous improvement** enabled, a new delivery, a changed file, or new evidence can trigger a review. Choose **Ask first** to see how the agent reproduced each issue and decide which to fix. **Improve automatically** lets SelfMe fix and retest within the agreed scope, stopping at the round limit. You decide which new feature suggestions to pursue.

## Control your computer by voice

Turn on **Awaken (Beta)** and say what you want to accomplish. SelfMe uses what it sees on screen to work out how to do it. It can switch apps, use the mouse and keyboard, and check the result. You can ask questions, change your mind, or stop it at any time.

> Hide the Explorer and drag the tests to the right so I can compare them with the code.

<p align="center">
<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="./.github/images/awaken-en-dark-still.webp">
  <source media="(prefers-reduced-motion: reduce)" srcset="./.github/images/awaken-en-light-still.webp">
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/awaken-en-dark.webp">
  <img src="./.github/images/awaken-en-light.webp" width="100%" alt="Awaken hides the Explorer in VS Code and drags the test tab to the right, leaving parking.ts and parking.test.ts visible side by side.">
</picture><br>
<em>Awaken demonstration · Arranging tabs side by side in VS Code</em>
</p>

Awaken is optional and uses your own OpenAI API key, billed separately. While active, it sends your voice, submitted text, and the entire display with the Awaken icon to OpenAI. [Set up and use Awaken](https://selfme.ai/en/docs/awaken.html)

## Reuse the way you work

Start with a conversation. Use `+` to bring in files, folders, and tools, or `@` to search and mention experts. For a second opinion, have several experts review the same work independently. SelfMe can bring their findings together, and you can follow up with any expert directly.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/workbench-en-dark.webp">
  <img src="./.github/images/workbench-en-light.webp" width="100%" alt="The conversation menu next to the Product and interaction design workbench. Inspect the workflow, skills, and experts before choosing where to start.">
</picture>
</p>

- **Experts** have defined responsibilities and instructions you can inspect. SelfMe and individual experts can use different local AI tools. They share the conversation’s approval settings. Each tool’s own permission rules still apply.
- **Workbenches** combine stages, skills, experts, and instructions. The 16 built-in workflows cover development, design, research, writing, and more. Start from scratch or bring work in progress and choose only the stages you need.
- **Skills and plugins** make methods portable across tasks. Skills can include scripts, templates, and reference files. Plugins group related methods and tools. Open a plugin to see its skills and manifest.
- **Connectors** give agents access to GitHub, Tencent Docs, and custom MCP services. What an agent can read or change depends on the service and the permissions you grant.

Ask SelfMe to turn a method that worked into a draft skill, plugin, expert, or workbench. Review and edit the draft in the conversation before saving it.

## Get started

To work in chat, connect **one** of the tools below. No SelfMe account is required. Your tool and provider handle sign-in, model access, subscriptions, and API charges.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/tools-dark.webp">
  <img src="./.github/images/tools-light.webp" width="100%" alt="Eight supported tools and their commands. Codex (codex), Claude Code (claude), Antigravity CLI (agy), Grok Build (grok), Kimi Code (kimi), Qwen Code (qwen), MiniMax Code (mcode), and DeepSeek Harness (dsh).">
</picture>
</p>

1. **Open SelfMe.** [Download SelfMe](https://selfme.ai/en/#get) and follow the [installation guide](https://selfme.ai/en/docs/install.html), or [run from source](#development).
2. **Connect a tool.** In **Settings → AI tools**, select a tool and choose **Detect**. If it’s missing, choose **Install** where available. Use **Open in Terminal** to sign in if needed, then **Recheck** in SelfMe.
3. **Start a conversation.** Ask for what you need. To work in an existing folder, create a project and link the folder. Future conversations in that project can draw on its context.

Change the interface language in **Settings → General → Language**. You can also specify the language for a reply or deliverable in your message.

<details>
<summary><strong>Tool commands and connection troubleshooting</strong></summary>

Successful detection means SelfMe found the tool. Running a request checks whether the account, model, and service work together.

- Use **Open in Terminal** and try a short prompt in the same directory. Check the selected account, model, and service.
- If that works, check the default assistant and the tool selected for this conversation. Experts can also have their own tool assignments.
- If the issue persists, [file a report](https://github.com/Q1D40/selfme/issues/new?template=bug.yml) with your OS, app and tool versions, steps, and a redacted error excerpt.

| Tool             | Command  |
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

## Data, permissions, and cost

- **On your computer.** SelfMe stores projects and conversations locally. Dictation in the chat composer transcribes speech on the device into a draft. Backups exported from SelfMe are **unencrypted**. Store them securely.
- **External services.** AI tools, browsers, and connectors may send content to other services. Expert collaboration, memory consolidation, and continuous improvement can consume account quota.
- **Availability.** Tasks run on your computer. Sleep or shutdown can interrupt them. Computer use also requires the appropriate system permissions.

[Data, deletion, and backups](./PRIVACY.md#english) · [Report a security issue privately](./SECURITY.md#english)

## How it works

In chat, **SelfMe Harness** selects relevant project context, prepares the skills and tools for a task, and coordinates experts as needed. The selected local AI tool uses its configured model service. Actions, approvals, and results return to the conversation for review and can inform later tasks.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/images/architecture-en-dark.webp">
  <img src="./.github/images/architecture-en-light.webp" width="100%" alt="SelfMe Harness connects the desktop app with project history, workbenches and skills, local AI tools, extensions, and project files.">
</picture>
</p>

## Development

Use Git, Node.js **24.11 or later**, and npm. CI runs on Node.js 26. On macOS, install Xcode Command Line Tools. To build the Windows computer-use helper, install the latest .NET 10 SDK. The bundled .NET 10 runtime must be at least 10.0.16.

```sh
git clone https://github.com/Q1D40/selfme.git
cd selfme
npm ci
npm run build
npm start
```

The first build downloads and verifies the speech model and native speech components. Electron may download on first launch. Allow access to GitHub and the npm registry. The development app keeps its data in a separate `SelfMe-dev` directory.

| Command         | Purpose                                                                      |
| --------------- | ---------------------------------------------------------------------------- |
| `npm run dev`   | Run the desktop app with live updates to the interface.                      |
| `npm test`      | Run the automated tests without a live AI account.                           |
| `npm run check` | Check formatting and distribution notices, build the app, and run the tests. |

## Contributing and support

A reproducible issue, a translation fix, or a regression test is a good first contribution. For new capabilities, changes in interaction design, or wider permissions, start by describing the problem. Remove credentials, private paths, and conversation content before posting.

[Report a bug](https://github.com/Q1D40/selfme/issues/new?template=bug.yml) · [Propose a change](https://github.com/Q1D40/selfme/issues/new?template=proposal.yml) · [Contributing](./CONTRIBUTING.md#english) · [Changelog](./CHANGELOG.md#english) · [Website repository](https://github.com/Q1D40/selfme-website)

## License and brand

SelfMe’s original code is licensed under the [MIT License](./LICENSE). Keep the copyright and license notices when distributing the software or substantial portions of it. Local builds and contributions can retain SelfMe branding. Use your own name and visual identity for an independent product. See the [brand policy](./TRADEMARK.md#english) and [third-party notices](./THIRD_PARTY.md).
