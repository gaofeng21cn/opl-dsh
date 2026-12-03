<p align="center"><strong>English</strong> | <a href="README.zh-CN.md">中文</a></p>

# OPL DSH

[![Status: Archived](https://img.shields.io/badge/Status-Archived-64748B)](#project-status-frozen) [![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE) [![Windows x64](https://img.shields.io/badge/Windows-x64-0078D6)](#install) [![macOS arm64](https://img.shields.io/badge/macOS-arm64-000000)](#install) [![Linux](https://img.shields.io/badge/Linux-x64%20CLI%2FWeb-4B5563)](#install)

<a id="project-status-frozen"></a>

> [!IMPORTANT]
> **Project Status: Archived — Recommend migrating to [CrommaCode](https://cromma.ai/code) ([GitHub](https://github.com/CrommaAI/crommacode))**
>
> OPL DSH is frozen at reference baseline [`OPL DSH v0.2.97`](https://github.com/gaofeng21cn/opl-dsh/releases/tag/opl-dsh-v0.2.97) (paired with official DeepSeek Harness `0.2.3-alpha.3`). Only this final release is retained on GitHub Releases, with no planned feature updates, routine maintenance, or automated releases; the repository is now archived as a read-only reference baseline.
>
> Because **[CrommaCode](https://cromma.ai/code)** provides a more mature desktop platform and multi-agent workflow across Claude Code, Codex, Gemini CLI, Cursor CLI, OpenCode, and more, we recommend using CrommaCode instead. The `v0.2.97` installers and documentation below remain available for reference.

**OPL enhancement suite for official DeepSeek Harness — use OPL Gateway models, run Codex/Claude/Gemini/Grok harnesses in DSH, or delegate tasks back from Codex.**

Sign in to OPL Gateway inside DeepSeek Harness (DSH) Desktop to use the models your account can access. Use OPL DSH standalone, or connect it to domain agents you already run in One Person Lab.

- **Run models with their official execution engines in DSH.** Pair GPT with Codex CLI, for example, so Codex CLI reads project files and runs tests directly inside a DSH conversation — models come from your Gateway group while tools run through your local CLI. [Set up your first model combination](docs/model-harness-guide.md)
- **Delegate tasks from Codex to DSH.** Hand off work inside a Codex chat for DSH to run with a chosen model combination. Completion receipts return to the same chat so Codex can inspect tool output and continue. [One-click setup & delegation example](docs/codex-task-delegation.md)

<a id="install"></a>

## Download & Install

[Download Windows x64 Installer (EXE)](https://github.com/gaofeng21cn/opl-dsh/releases/latest/download/OPL-DSH-Installer-windows-x64.exe) · [Download Apple Silicon Mac Installer (DMG)](https://github.com/gaofeng21cn/opl-dsh/releases/latest/download/OPL-DSH-Installer-mac-arm64.dmg)

<details>
<summary>Other install options (CLI scripts, Homebrew, Linux CLI/Web)</summary>

<br>

macOS · Apple Silicon:

```sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/gaofeng21cn/opl-dsh/main/install.sh)"
```

Windows · x64 (PowerShell):

```powershell
& ([scriptblock]::Create((Invoke-RestMethod https://raw.githubusercontent.com/gaofeng21cn/opl-dsh/main/install.ps1)))
```

Homebrew (Apple Silicon Mac):

```sh
brew tap gaofeng21cn/opl-dsh https://github.com/gaofeng21cn/opl-dsh.git
brew install --cask gaofeng21cn/opl-dsh/opl-dsh
```

To update a Homebrew installation later, run `brew upgrade --cask gaofeng21cn/opl-dsh/opl-dsh`.

<a id="linux-cli-web"></a>

**Linux x64 (Official DSH CLI/Web)**

Linux x64 uses the official `dsh` CLI/Web with an isolated profile defaulting to `opl-linux`, leaving any existing `web` profile untouched. Prepare Node.js `^24.22.3` or `>=26.13.1`, `pnpm`, and official `dsh` matching `officialVersion` in `dist/artifact.json`, then run:

```sh
git clone https://github.com/gaofeng21cn/opl-dsh.git
cd opl-dsh
npm ci --ignore-scripts
npm run build
node installer/install-linux.mjs "dist/OPL DSH 一键安装"
"$HOME/.local/share/OPL DSH Suite/launch-opl-linux.sh"
```

The launcher listens on `127.0.0.1:4180` and prints an authenticated URL. Set `OPL_PROFILE_NAME` to use another isolated profile (not `desktop` or `web`), and `OPL_LINUX_PORT` to change the port. Installation uses the official plugin manager; automatic enhancement updates are not available on Linux — rebuild and rerun the same installer command to update.

</details>

### Desktop First Run

1. **Install and open DeepSeek Harness.** The Windows and macOS installers download and verify the official Desktop app, then install the single OPL plugin (`@one-person-lab/dsh-opl`) and Codex Skill — no pre-installed Git, Node.js, or other OPL apps required. Exit DSH before upgrading an existing installation. Because the installers are unsigned, your OS may ask you to allow opening on first run.
2. **Choose a model source.** On first launch, pick **OPL Gateway**, **DeepSeek Official**, or **Sign in later**. Gateway users can check balance, toggle model groups, and manage available models in one place under **Settings → OPL Gateway**. [First-run & login guide](docs/first-run.md)
3. **Send your first message.** Select any model to start chatting with its out-of-the-box default engine (DeepSeek → DSH, GPT → Codex CLI, Claude → Claude Code, Gemini → Antigravity CLI, Grok → Grok Build). If a default engine is not installed yet, click one-click install in the composer's **Execution Engine** panel or switch in place to another compatible engine such as DSH. [Models & execution engines guide](docs/model-harness-guide.md)

## With One Person Lab

One Person Lab is built for multi-round knowledge work such as papers, grant proposals, and research reports, with OPL App serving as the workbench for tracking progress and deliverables. If you prefer working inside DSH conversations, you can use OPL DSH standalone or connect the same domain agents. [Explore One Person Lab](https://github.com/gaofeng21cn/one-person-lab/blob/main/README.md) · [OPL App](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/README.md)

For example, if you have installed and activated the medical research agent MAS via OPL Framework, you can select it from **Agent Presets** in a new DSH session to run with its domain workflow. Domain packages are managed by OPL Framework; you do not need Framework installed just to use model combinations or Codex delegation. [Configure domain agent presets](docs/cross-harness-team.md#opl-领域智能体预设)

## More Workflows

| What you want to do | Where to start |
| --- | --- |
| Switch model sources or change execution engines in the composer | [OFM free models](docs/model-harness-architecture.md#第三方模型插件) · [MiniMax official account](docs/minimax-code.md) · [Channel & engine adaptation scope](docs/harness-adaptation.md) |
| Use OPL Gateway models in Codex | One-click setup in DSH under **Settings → OPL Gateway → Configure External Codex**. Windows supports native or WSL; macOS uses the system Keychain. [Setup steps](docs/first-run.md#在-codex-中使用-opl-网关) |
| Assign engines to team roles or delegate across engines | [DSH teams & roles](docs/cross-harness-team.md) · [Delegate tasks from Codex](docs/codex-task-delegation.md) |
| Manage long conversation context | The DSH engine enables [Billion Context](https://github.com/ranxianglei/billion-context) by default. Run `/acp` in a new session to check compaction status, or disable/uninstall it under **Plugins → Installed Plugins** and restart to restore DSH's built-in compaction. |
| Search the web in chat | After signing in to OPL Gateway, web search defaults to **GPT-6.2 Sol** through the gateway with no extra search key required. If you have a DeepSeek official API key configured, choose **DeepSeek Search API** under **Settings → Web Search & Fetch → Search**. |
| Desktop automation (Computer Use) | Provided directly by the native `@deepseek-ai/dsh-cua-bundle` plugin bundled with unmodified official DSH Desktop, following official plugin enablement and permissions. |
| Conversations & files | [Chat outside a project](docs/everyday-guide.md#在项目外聊天) · [Edit & resend a message](docs/everyday-guide.md#修改已经发出的消息) · [Open delivered files](docs/everyday-guide.md#打开回复里交付的文件) |
| Progress & usage | [Set progress timeout](docs/everyday-guide.md#progress-timeout) · [Desktop notifications](docs/everyday-guide.md#desktop-notifications) · [Choose turn-count scope](docs/everyday-guide.md#编辑后为什么有两种轮数) · [Inspect token usage & context window](docs/everyday-guide.md#token-context) |
| Preferences | [Remember permission presets](docs/everyday-guide.md#remember-permissions) · [Pin Windows window title](docs/everyday-guide.md#window-title) · [Use Git Bash on Windows](docs/everyday-guide.md#git-bash) |

## Updates & Data

| Component | Where to update |
| --- | --- |
| Official DSH Desktop | Use DeepSeek Harness's built-in updater. |
| OPL Enhancement Suite | Check available versions under **General Settings → Updates**. Release summaries appear below the version number when provided; click **Update Now** once a compatible update is ready. |
| Execution Engines & Custom ACP | One-click install or update built-in engines, or add custom standard ACP engines under **Settings → Execution Engines & Collaboration**. Engines marked **Managed Separately** update via their original install channel. [Engine update guide](docs/model-harness-guide.md#更新引擎) |
| OFM Plugin | Use the plugin's own upgrade entry inside **OFM Model Service**. |

Reinstalling preserves logins, sessions, and settings. Official Desktop data is stored in `~/.dsh`, while enhancement bundles and caches live in `OPL DSH Suite`. [Releases & release notes](https://github.com/gaofeng21cn/opl-dsh/releases/latest) · [Data locations & development guide](docs/development.md)

## About

OPL DSH is independently maintained by One Person Lab and is not affiliated with DeepSeek. Desktop runtime, sessions, and permissions are provided by official DeepSeek Harness or your chosen execution engine. [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [Documentation Index](docs/README.md) · [Model & Harness Architecture](docs/model-harness-architecture.md) · [Compatibility Qualification](docs/compatibility.md)

Licensed under the [Apache License 2.0](LICENSE); source attributions and retained third-party licenses are in [NOTICE](NOTICE).
