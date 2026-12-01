# OPL DSH Computer Use 架构选型与中台接入规划

Owner: `opl-dsh`  
State: `active_ssot`  
Updated: `2026-12-01`

本文是 OPL DSH 在桌面操控（Computer Use）方向的技术调研结论、架构决策、跨 Harness 复用方案与分阶段演进规划的唯一真相归口（SSOT）。

> 说明：本文区分当前实现与真实运行时验收。对外用户文档（如 `README.zh-CN.md`）只描述已落地并验证的行为。

## 1. 核心架构决策（SSOT 结论）

在 `opl-dsh`（官方 DeepSeek Harness 增强套件 / 本地 Agent 中台）中，Computer Use 采用**“DSH 原生默认兜底 + Cua Driver（MCP 形态）作为中台跨 Harness 统一推荐底座”**的分层策略：

1. **DSH 自身执行引擎保留官方默认原生 CUA**：遵循 [官方 DSH 能力复用检查](dsh-reuse-audit.md) 的“官方能力优先”红线，DSH 原生会话继续直接由未修改官方桌面随附的 `@deepseek-ai/dsh-cua-bundle` 提供桌面操控能力，不在 `@one-person-lab/dsh-opl` 中重复封装或强绑第二套 CUA 驱动。
2. **多 Harness 中台统一推荐独立安装的 `cua-driver`（MCP 形态）**：按 [Agent 中台定位与桌面工作流继承](agent-platform-positioning.md) 的“工作流配置只配一次、各官方 Harness 自治继承”原则，Antigravity、Codex CLI、Claude Code 通过各自原生 MCP 配置共同挂载本机同一个 `cua-driver mcp` 进程，共享一次系统权限授权并获得后台不抢焦点能力；`opl-dsh` 无需编写任何 CUA 专有适配代码。
3. **明确禁止默认采用 `Cua Driver native`（进程内 SDK）**：[`@deepseek-ai/dsh-experimental-computer-use-cua-driver-native`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/computer-use-cua-driver-native/README.zh.md) 将原生运行时直接加载到 DSH 主机进程内，桌面权限被迫耦合到宿主应用，且上游已明确提示**原生崩溃可能连带终止整个 DSH 主机进程**；因此任何使用 `cua-driver` 的路径一律优先采用独立进程隔离的 MCP 形态。

## 2. 上游技术调研基线（2026-12-01 核查）

### 2.1 DSH 官方 Computer Use 架构与四种 Provider

DeepSeek Harness 的 [`@deepseek-ai/dsh-computer-use`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/computer-use/computer-use/README.md) 是**单槽位独占注册服务**——同一次部署只能挂载 1 个桌面驱动，不支持运行时动态切换，且不负责跨会话桌面串行协调（见 [DSH Computer Use 子系统文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/computer-use.md)）。上游官方共维护 4 种 Provider：

| DSH Provider | 性质 | 底层实现 | 权限与进程边界 | 工具形态与核心特点 |
| --- | --- | --- | --- | --- |
| **macOS CUA**（`@deepseek-ai/dsh-cua-macos`） | 官方默认原生 | DeepSeek 自研 Swift helper（macOS Accessibility / Screen Recording） | 独立预签名 helper 进程（Unix socket）；走 DSH 共享 CUA 库按应用弹窗审批与持久化授权 | 代码化操控（`cua_get_api_reference` / `cua_run_code` / `cua_reset`）；macOS 随官方桌面开箱可用 |
| **Windows CUA**（`@deepseek-ai/dsh-cua-windows`） | 官方默认原生 | DeepSeek 自研 .NET helper（Windows UI Automation） | 同上，面向 Windows 桌面 | 同上；截至官方 `0.2.3-alpha.2`，Windows 安装包尚未随包打包 `dsh-cua-windows.exe`（待 `0.2.3-alpha.3+` / `rc` 补齐） |
| **Cua Driver MCP**（[`@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/computer-use-cua-driver-mcp/README.zh.md)） | 官方实验性可选包 | 桥接本机已安装的 `cua-driver` 可执行文件（`args: ["mcp"]`） | 桌面权限归属独立的 `CuaDriver.app` / Cua Spaces 守护进程；进程隔离 | 直接暴露上游工具目录（固定命名空间 `mcp__cua-driver-mcp__`）；无专用 DSH 权限 UI，安装与授权由上游负责 |
| **Cua Driver native**（[`@deepseek-ai/dsh-experimental-computer-use-cua-driver-native`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/computer-use-cua-driver-native/README.zh.md)） | 官方实验性可选包 | 进程内加载 `@trycua/cua-driver` npm 原生依赖 | 权限需直接授给启动 DSH 的宿主应用；原生崩溃会终止 DSH 主进程 | 工具前缀 `cua_driver_native__`；仅适合受控实验环境，**不纳入 OPL 推荐路线** |

### 2.2 Cua Driver 核心特性与边界

[Cua Driver](https://github.com/trycua/cua/blob/main/libs/cua-driver/README.md) 是开源项目 [trycua/cua](https://github.com/trycua/cua) 的底层跨平台桌面执行驱动（纯执行层，不内置大模型与 Agent 循环）：

- **后台操控不抢焦点**：在支持的平台与应用上通过后台通道投递输入（macOS SkyLight、Windows 合成光标覆盖 Win32/WPF/WinUI/UWP/Electron、Linux X11/XWayland 下 AT-SPI 2 + XTEST，见 [Cua Blog](https://cua.ai/blog)），不移动用户物理鼠标指针，也不抢夺前台焦点。
- **跨平台与三形态接入**：支持 macOS 14+、Windows 10/11 与 Linux（X11 及部分 Wayland 合成器），提供标准 stdio MCP（`cua-driver mcp`）、CLI（`cua-driver call`）与进程内 SDK。
- **macOS 权限解耦**：系统「辅助功能」与「录屏」权限只授予常驻的 `CuaDriver.app`（或 macOS 26+ 上的 Cua Spaces），各外部 Agent 通过 `cua-driver mcp` 通信即可，无需给每个 CLI/宿主单独授权。
- **协议区分**：`cua-driver`、CLI 与 SDK 为 **MIT** 开源协议；配套桌面应用 `Cua Spaces` 为 **FSL-1.1-MIT**（源码可用，个人免费、团队收费，见 [AI Agents List 评测](https://www.aiagentslist.io/agents/cua)）。文档与开源默认指引优先推荐独立 `cua-driver` 安装脚本，将 `Cua Spaces` 作为 macOS 26+ 可选伴侣。

## 3. 与 Agent 中台路线的对齐（当前实现与分阶段验收）

截至 2026-12-01，阶段一和阶段二的配置继承改造已进入当前工作树。对应实现和官方配置来源如下：

| 执行引擎 | 当前适配器 | 当前实现 | 官方配置来源 |
| --- | --- | --- | --- |
| **Antigravity (`agy`)** | `antigravity/shell.ts`、`bridge.ts` | macOS/Linux 保留当前 `HOME`、`GEMINI_CLI_HOME` 与项目目录；Windows 继续使用套件 profile 与 Git Bash Hook。Gateway 模型通过一次性 `--settings` 选择。 | Gemini 用户配置、项目规则、Skill、MCP 与 Hook。 |
| **Codex CLI (`codex`)** | `codex.ts`、`native-harness-bridge.ts` | 不再设置会话级 `CODEX_HOME`；保留显式环境配置。仅在确有 DSH 桥接 MCP 时附加 `mcp_servers`。 | `~/.codex/config.toml` 和项目 `.codex/config.toml`。 |
| **Claude Code (`claude`)** | `claude.ts`、`native-harness-bridge.ts` | 不再设置会话级 `CLAUDE_CONFIG_DIR`；保留显式环境配置。SDK 设置源包含 `user`、`project`、`local`。 | 用户和项目设置、`CLAUDE.md`、MCP 与 Hook。 |

### 3.1 阶段一：Antigravity + OPL Gateway + Gemini

阶段一代码路径、单元测试、桥接测试与完整 `npm test` 验收已完成。Antigravity Desktop 与 DSH 对个人规则、项目规则、Skill、MCP、Hook、审批和并发会话的真实行为对照仍需单独验收，详见 [阶段一验收记录](agent-platform-positioning.md#63-当前落地状态)。

本机一次性安装与注册方式如下，参考 [Google AI Studio Gemini + Antigravity + Cua Driver 指南](https://aistudio.google.com/learn/partner-cua-computer-use-gemini)：
   - 安装并授权：`curl -fsSL https://cua.ai/driver/install.sh | bash`，运行 `cua-driver permissions grant` 与 `cua-driver permissions status` 确认「辅助功能」与「录屏」已就绪，用 `cua-driver call list_apps` 冒烟。
   - 绝对路径注册：`agy mcp add cua-driver "$(command -v cua-driver)" mcp`（写入 `~/.gemini/config/mcp_config.json`），使用绝对路径防止 DSH Desktop GUI 子进程缺少交互式 shell 的 `PATH`。
   - 放行策略可选：默认不写白名单，配合 `opl-dsh` 的 `workspace` 档位经 ACP `session/request_permission` 走 DSH 原生审批弹窗；若需免弹窗放行，在 `~/.gemini/antigravity-cli/settings.json` 中配置 `"permissions": { "allow": ["mcp(cua-driver/*)"] }`（切勿在其中写死与 Gateway 冲突的 `modelProvider`）。
完整的 Gateway 端到端桌面对照验收仍需全程仅使用 OPL Gateway 凭据完成：
   - **纯 Gateway 热继承**：在 OPL DSH 新开「OPL Gateway + Gemini + Antigravity」会话，调用 `cua-driver` 只读列出后台窗口，确认流量走回环代理、窗口列表真实返回且前台不失焦。
   - **热变更验证**：不改 OPL DSH 任何设置，仅在 Antigravity 侧停用/重新启用 `cua-driver`，新开 DSH 会话立即同步生效。
   - **审批一致性**：`workspace` 档位下无白名单时触发 DSH 原生审批弹窗（拒绝不执行）；加入 `mcp(cua-driver/*)` 白名单后新开会话免弹窗后台完成计算器等操作并读回验证结果。
   - **并发与隔离**：同时开启 Antigravity Desktop 与 2 个 OPL DSH Antigravity 会话并发调用 `cua-driver` 并测试 `session/load` 历史恢复，确认无 `~/.gemini` 锁冲突或会话串台。

### 3.2 阶段二：Codex CLI 与 Claude Code 横向共享

Codex 与 Claude Code 的配置继承改造和环境测试已落地。Codex 保留本机 MCP 配置，同时按会话注入 Gateway 模型来源。Claude SDK 开放用户、项目、本机设置源，并按会话注入模型端点与凭据。以下命令将本机 Cua Driver 注册到各 Harness：

| 执行引擎 | 一次性注册命令 | 推荐配置要点 | OPL Gateway 兼容优势 |
| --- | --- | --- | --- |
| **Codex CLI** | `codex mcp add cua-driver -- "$(command -v cua-driver)" mcp`（见 [Codex MCP 文档](https://learn.chatgpt.com/docs/extend/mcp)） | 在 `~/.codex/config.toml` 中设置 `required = false`、`startup_timeout_sec = 20`、`tool_timeout_sec = 120`、`default_tools_approval_mode = "writes"`（只读自动放行、写操作仍审批，见 [Corsair 指南](https://corsair.dev/blog/codex-mcp)） | 仅通过单次 CLI `-c` 覆盖模型/端点，与 `~/.codex/config.toml` 中的 MCP 配置解耦 |
| **Claude Code** | `claude mcp add --scope user --transport stdio cua-driver -- "$(command -v cua-driver)" mcp`（见 [Pinggy 指南](https://pinggy.io/blog/best_computer_use_mcp_servers/)） | 用户级写入 `~/.claude.json`；项目级可用 `--scope project` 写入 `.mcp.json`；审批规则由 `~/.claude/settings.json` 与 SDK 权限回调共同控制 | 绕开 Claude 官方内置 Computer Use 仅限 `claude.ai` Pro/Max 登录且不支持第三方端点的限制，经 OPL Gateway 照常可用 |

### 3.3 DSH 自身引擎的可选切换路径（进阶用户）

DSH 原生引擎默认继续使用官方 `@deepseek-ai/dsh-cua-bundle`。若用户希望 DSH 原生会话也切换至后台不抢焦点的 `cua-driver`（例如在 Linux 上使用，或在 Windows 官方未随包打包 `dsh-cua-windows.exe` 期间），可在官方 DSH 组合配置中停用原生 bundle 并显式挂载 [`@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/experimental/computer-use-cua-driver-mcp/README.zh.md)：

- 最小配置：`@deepseek-ai/dsh-computer-use` + `@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp`（`command` 建议填 `cua-driver` 绝对路径，`args: ["mcp"]`）。
- 已知边界：该包为上游实验性发布，无运行时驱动切换、无 DSH 专用权限 UI，且与原生 bundle 互斥（同一组合只能激活一个 Computer Use Provider）。

## 4. 跨仓共存与安全红线

1. **与 `one-person-lab-app`（OPL App）内建 `dsh_cua` 的共存边界**：OPL App 启动 Codex App Server 时会通过 `-c mcp_servers.dsh_cua.*` 动态注入 DSH 原生 CUA，且不修改 `~/.codex/config.toml`。若同一台机器在 `~/.codex/config.toml` 全局注册了 `cua-driver`，OPL App 中的 Codex 会话会同时看到 `dsh_cua` 与 `cua-driver` 两套桌面操控工具。规避方案二选一：
   - 在 OPL App「设置 → Capabilities → Computer Use」关闭内建 `dsh_cua`，统一使用 `cua-driver`；
   - 或将 `cua-driver` 仅配置在需要它的受信任项目 `.codex/config.toml` 中，避免全局重复暴露。
2. **禁止混装上游 `cua-driver` 与魔改发行版（如 `qwen-cua-driver`）**：两者共用 `~/.cua-driver` 状态目录，混装会导致状态覆盖与运行异常（见 [qwen-code cua-driver README](https://github.com/QwenLM/qwen-code/blob/main/packages/cua-driver/README.md)）。
3. **跨会话并发与高风险操作保护**：后台不抢焦点不等于无风险，也不代表不同 Agent 可并发写同一窗口。多 Harness 并发时禁止两个会话同时操控同一目标应用窗口；涉及支付、删除、系统设置、终端与凭证管理的操作必须保留人工审批，或通过 Cua Driver 工具访问策略做显式限制。
