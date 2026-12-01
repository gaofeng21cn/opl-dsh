# OPL DSH Agent 中台定位与桌面工作流继承

Owner: `opl-dsh`
State: `active`
Updated: `2026-12-01`

本文是 OPL DSH 产品定位、架构解耦原则与分阶段演进路线的唯一真相归口（SSOT），用于指导后续 Antigravity、Codex、Claude Code 等外部官方 Harness 的接入改造与验收。

> 说明：本文区分**当前已实现基线**与**目标演进路线**。对外用户文档（如 `README.zh-CN.md`）仅描述已落地并实测验证的行为；阶段性改造完成后再同步更新用户文档。

## 1. 核心产品定位

OPL DSH 在保持**官方 DeepSeek Harness 轻量化增强套件**工程形态的前提下，产品定位明确升级为：**以 OPL Gateway 为统一模型底座、能够等价平替各官方桌面 Agent 的本地 Agent 中台。**

用户选择在 OPL DSH 而不是各家官方桌面版（如 Antigravity Desktop、Codex Desktop）中运行任务，核心动因是两点：

1. **统一模型供给**：通过 **OPL Gateway** 统一管理模型渠道、分组权限与计费出口，无需受限于单一厂商官方账号。
2. **统一交互与协作工作台**：在同一个桌面入口中打开项目、调用不同模型与对应官方执行引擎、完成跨 Harness 协作，而不需要在多个官方桌面 App 之间来回切换。

要让这一中台定位真正成立，OPL DSH 必须兑现一项核心体验承诺：**用户在各官方桌面配好的工作流，切到 OPL DSH 后照常工作，体验等价，绝不要求用户在 DSH 里重配一套。**

## 2. 四条核心架构原则

1. **模型供给与工作流彻底解耦**
   - **模型来源归 OPL Gateway（或用户选定的模型来源）**：切换付费渠道或模型分组时，只替换本次会话的模型、端点与凭据，绝不连带替换、隔离或屏蔽原有工作流配置。
   - **工作流能力归所选官方 Harness 自治**：选择 Antigravity 即加载用户的 Antigravity 配置，选择 Codex 即加载用户的 Codex 配置。
2. **配置“只配一次，各配各的”**
   - 不同 Harness 的规则文件、Skill 体系、MCP 配置、插件与 Hook 模型天然不同，OPL DSH **绝不另建一套大一统配置层**，也不向所有 Harness 强行注入同一套通用配置。
   - 用户在 Antigravity Desktop 新增一条 `GEMINI.md` 规则或停用一个 MCP，下一次在 OPL DSH 新开 Antigravity 会话时应自然跟随生效；Codex 等其他 Harness 同理。
3. **交互与审批体验等价**
   - OPL DSH 不只是“转发 CLI 输出”，还要完整承接官方 Harness 的工具审批回调（如 ACP `session/request_permission`），把桌面端本应向用户确认的操作带回 DSH 原生审批弹窗，而非一律静默放行。
4. **透明展示，零重复维护**
   - DSH 设置页仅透明展示当前命中的官方程序路径、版本、配置来源及已知能力差异，不要求用户在 DSH 中维护第二份规则、Skill 或 MCP 清单。

### 2.1 原来做法、目标做法与达成逻辑

| 维度 | 原来做法 | 目标做法 | 为什么能达成 |
| --- | --- | --- | --- |
| 模型入口 | DSH 通过回环代理提供 Gateway 模型，但同时给每个 Antigravity 会话创建独立配置目录。 | OPL Gateway 只负责本次会话的模型、端点与临时凭据，官方 Harness 仍从自己的用户环境启动。 | Gateway 代理继续掌握模型流量，`--settings` 只做一次性模型提供方覆盖，不替换 Harness 的工作流目录。 |
| 规则与能力 | 会话级 `GEMINI_CLI_HOME` 隔离目录只包含 DSH 写入的设置，个人规则、Skill、MCP 与 Hook 可能不可见。 | macOS/Linux 复用用户实际 `HOME` 与 `GEMINI_CLI_HOME`，Windows 保留现有隔离 Hook，逐个平台验证。 | 官方 `agy` 按自己的配置发现规则和扩展，用户在桌面版配置一次即可被同一 Harness 读取。 |
| 权限审批 | 统一传入 `--dangerously-skip-permissions`，桌面端需要确认的动作不会回到 DSH。 | `full-access` 才跳过审批，`workspace` 不传跳过参数，由 ACP `session/request_permission` 回到 DSH 原生审批。 | 复用官方 Harness 的权限决策和已有 ACP 审批闭环，模型执行与用户授权仍由各自负责人处理。 |
| Harness 配置 | OPL 适配器可能为不同执行器准备自己的配置目录和注入项。 | 每个 Harness 保留自己的规则、Skill、MCP、插件、Hook 与信任状态，OPL 只保存模型 × Harness 执行组合。 | 配置的唯一负责人仍是对应官方 Harness，DSH 不需要复制或同步另一套工作流状态。 |
| DSH 角色 | DSH 更像把官方 CLI 输出接进聊天窗口的包装层。 | DSH 是统一入口和工作台，负责选择模型与 Harness、承接流式输出、审批和跨 Harness 协作。 | 官方 Harness 继续执行 Agent 循环和工具，DSH 只补充 Gateway 接入、组合调度、审批承接与协作编排。 |
| 验收方式 | 只验证 CLI 能启动、模型路由能返回和桥接单测通过。 | 同一个项目、同一个任务分别从桌面版和 DSH 执行，再验证规则、Skill、MCP、Hook、审批、热修改与会话恢复。 | 只有同一官方运行时的真实行为对照，才能证明“工作流一致”；单元测试只证明桥接契约本身。 |

## 3. 与既有仓库红线的对齐

升级为 Agent 中台不改变 [AGENTS.md](../AGENTS.md) 与 [OPL Flow 控制塔与桌面底部体验约定](opl-flow-workbench-integration.md) 确立的轻量化工程边界：

- **官方能力优先，不自造第二套 Agent 循环**：会话引擎与工具执行继续由官方 DeepSeek Harness 及本机官方 Harness 运行时负责，OPL 只补足模型供给注入、组合调度、审批桥接与跨 Harness 协作的差额。
- **不强依赖 `opld`，外部生态保持只读薄壳**：OPL Flow 总控看板与 Framework 领域智能体预设继续保持未安装即零存在感、已安装仅只读消费，不越界接管 OPL Studio（`opl-host-core`）或 `opl-framework-bridge` 的控制面职责。

## 4. 当前已实现基线与差距（2026-12-01 核查）

| DSH 组合路线 | 当前实际实现 | 与等价桌面体验的核心差距 |
| --- | --- | --- |
| **OPL Gateway + Gemini + Antigravity** | 启动本机官方 `agy acp`，经 [gemini-proxy.ts](../src/execution/host/adapters/antigravity/gemini-proxy.ts) 回环代理接入 OPL Gateway；macOS/Linux 通过一次性 `--settings {"modelProvider":"gemini"}` 选择 Gateway 模式，并保留用户实际的 `GEMINI_CLI_HOME`、`HOME`、项目目录和官方配置；`workspace` 档位不传 `--dangerously-skip-permissions`，`full-access` 档位才传。Windows 继续使用套件自有 profile 和 Git Bash Hook。 | 代码路径和 ACP 审批回调已有单元与桥接测试；个人规则、项目规则、Skill、MCP、Hook、桌面并发与 `session/load` 的真实桌面等价性仍需在本机官方运行时中验收。 |
| **Google 账号 + Antigravity** | 直接启动 `agy acp`，通过 [google-launch.ts](../src/execution/host/adapters/antigravity/google-launch.ts) 传入 `--settings '{"modelProvider":""}'` 保留用户主目录，复用官方 CLI 登录。 | 适配器同样仅接受 `full-access` 并硬编码 `--dangerously-skip-permissions`，审批行为与桌面端不一致；且非核心优先路线（用户优先需要走 OPL Gateway）。 |
| **GPT + Codex** | 启动官方 `codex app-server`，已解除对 `CODEX_HOME` 的每会话目录覆写（保留用户原生 `~/.codex` 或显式 `CODEX_HOME`），通过一次性 `-c` 参数注入 OPL Gateway 模型来源，并仅在存在桥接 MCP 时附加 `mcp_servers`。 | 适配器侧已不再屏蔽用户原生配置与 MCP；独立 CLI 与 Codex Desktop 随附运行时版本一致性及 `codex app-server proxy` 接续能力、真实桌面规则与既有 MCP 对照仍待实测验收。 |
| **Claude + Claude Code** | 经官方 Claude Agent SDK 驱动本机 `claude`，已解除 `CLAUDE_CONFIG_DIR` 隔离、将 `settingSources` 改为 `['user', 'project', 'local']` 并移除 `strictMcpConfig: true`；同时通过 SDK flag 级 `settings.env` 将端点与凭据锁回 OPL Gateway，防止个人 `settings.json` 中的 `env` 覆盖路由；显式 `full-access` 下恢复原生 `Agent`/`Task` 子代理；支持官方 `listSessions` 桌面会话发现与接续。 | 代码层已补齐路由锁定、`full-access` 子代理与会话接续；真实项目下仅凭 Gateway 凭据的完整工作流对照仍待实测补充验收。 |

## 5. 分阶段演进路线

| 阶段 | 核心目标 | 范围与验收重点 |
| --- | --- | --- |
| **阶段一（当前起点）** | 打通 **OPL Gateway + Gemini + Antigravity Harness** | **明确以 OPL Gateway 路线为起点**（不以 Google 账号路线为起点）。代码层已完成 `--settings` 单次注入、macOS/Linux 原生配置继承、Gateway 冲突凭据清理、`workspace` 审批透传和 `CommandLine` 预览兼容；仍须全程仅凭 OPL Gateway 凭据完成真实桌面对照验收。 |
| **阶段二（横向复制）** | 推广至 **Codex**、**Claude Code** 等其他桌面 / CLI Agent | 沿用“OPL Gateway 提供模型 + 所选 Harness 自治工作流”原则。已完成 Codex 解除 `CODEX_HOME` 隔离（`mcp_servers` 经真机实测确认为键级合并而非覆盖），Claude Code 解除 `CLAUDE_CONFIG_DIR` 隔离并开放 `settingSources: ['user', 'project', 'local']` 与用户 MCP、并以 flag 级 `settings.env` 防止用户配置劫持 Gateway 路由；待补充真实桌面全链路对照验收。 |
| **阶段三（深度互通）** | 与官方桌面版实现**双向会话接续** | 已基于官方公开接口落地 Codex（`thread/list` + `thread/resume`）与 Claude Code（`listSessions` + `getSessionInfo` + `resume`）的发现与绑定接续闭环，含 `activeWriterConflict` fail-closed 中文提示与前端引擎面板轻量入口；Antigravity `agy acp` 暂未开放目录级会话列表接口，继续按已知会话恢复。 |

## 6. 阶段一具体改造契约（OPL Gateway + Antigravity）

### 6.1 改造项

1. **以 `--settings` 单次注入替代 `GEMINI_CLI_HOME` 覆写**
   - 复用 [google-launch.ts](../src/execution/host/adapters/antigravity/google-launch.ts) 已验证的 `--settings` 机制，为 Gateway 路线提供 `{"modelProvider":"gemini"}` 单次覆盖（Windows 批处理入口传静态 JSON 文件路径 `gateway-settings.json`）。
   - [shell.ts](../src/execution/host/adapters/antigravity/shell.ts) 在 macOS / Linux（非 `win32`）下停止覆写 `GEMINI_CLI_HOME`、`USERPROFILE`、`APPDATA`、`LOCALAPPDATA`、`TEMP`、`TMP`，保留用户原生环境；原有 `profile` 目录仅用于存放 DSH 侧的 `--log-file`。
   - Windows（`win32`）暂保留现有 Git Bash Hook 隔离路径，待实测验证 `agy --settings` 是否支持无侵入追加 Hook 后再统一收敛，避免破坏 Windows Git Bash 接线。
   - [bridge.ts](../src/execution/host/adapters/antigravity/bridge.ts) 继续通过 [gemini-proxy.ts](../src/execution/host/adapters/antigravity/gemini-proxy.ts) 注入临时回环 `GEMINI_API_KEY` 与 `GOOGLE_GEMINI_BASE_URL`，并清理子进程环境中可能旁路回环代理的外部冲突 Key 变量。
2. **放开 `workspace` 权限档位并按档位控制跳过权限参数**
   - [antigravity.ts](../src/execution/host/adapters/antigravity/antigravity.ts) 将 `capabilities.permissions` 从 `['full-access']` 扩展为 `['workspace', 'full-access']`，并在 `prepare()` 中通过环境变量（如 `OPL_AGY_SANDBOX`）把会话权限档位传给 `bridge.ts`。
   - [bridge.ts](../src/execution/host/adapters/antigravity/bridge.ts) 仅在 `full-access` 下附加 `--dangerously-skip-permissions`；`workspace` 档位下不传该参数，由 `agy acp` 发出 `session/request_permission`。
3. **补齐审批回调字段兼容**
   - 复用 [acp.ts](../src/execution/host/acp.ts) 与 [harness.ts](../src/execution/host/harness.ts) 已有的 `session/request_permission` → DSH 原生审批弹窗 → `acp.answer()` 闭环。
   - [harness.ts](../src/execution/host/harness.ts) 的 `ask()` 已兼容 `rawInput.CommandLine`（Antigravity shell 工具参数名）作为命令预览；`options[].kind` 继续按 ACP 已验证的 `allow_once` / `reject_once` 处理，真实 Antigravity 版本若广告其他 kind 时再按回读结果扩展。
4. **核验共享配置目录后的会话隔离边界**
   - 实测验证多会话并发以及与 Antigravity Desktop 同时开启时，官方默认目录下是否存在锁文件、历史记录或 MCP 进程冲突，以及 `session/load` 能否按 `acpSessionId` 稳定隔离恢复。

### 6.2 阶段一验收标准

验收必须**全程仅使用 OPL Gateway 凭据**，在同一真实项目中执行：

1. **模型流量验证**：确认所有模型请求均经本地回环代理发往 OPL Gateway，不依赖也不触发 Google 账号登录。
2. **工作流等价验证**：执行一项同时依赖「个人 `GEMINI.md` 规则 + 项目规则 + 指定 Skill + 只读 MCP 工具 + 需审批命令」的任务，确认规则生效、Skill 触发、MCP 返回真实结果，且需审批操作在 DSH 弹出确认并按用户决定执行或拒绝。
3. **“只配一次”热继承验证**：仅在 Antigravity 侧修改一条个人规则或停用一个 MCP（不改任何 OPL DSH 设置），从 OPL DSH 新开 Antigravity 会话复测，确认修改立即生效。
4. **回归验证**：更新 `tests/execution/antigravity/` 下的 `adapter.spec.ts`、`bridge.spec.ts`、`shell.spec.ts`，通过 `npm run typecheck`、`npm run build`、`npm test`。

### 6.3 当前落地状态

- 已落地源码与测试：macOS/Linux 用户环境继承、Gateway `--settings` 覆盖、外部 Google 路由变量清理、`workspace`/`full-access` 权限分流，以及 `rawInput.CommandLine` 审批预览。
- 2026-12-01 macOS 实测使用构建后的 Antigravity 桥接、`OPL_AGY_SANDBOX=workspace`、临时运行目录和本机 OPL Gateway 凭据。官方 `agy 1.5.20` / `1.5.21` 成功完成 ACP 初始化、`gemini-api-key` 认证、创建会话和模型与推理档位回读。两版均声明支持 `loadSession`。另已核实 macOS 上 `agy` 与 Antigravity Desktop 的双端共享配置目录为 `~/.gemini/config/`（仅保存在桌面私有 `~/.gemini/antigravity/` 的旧 MCP 需迁入共享目录）。
- 首轮推理仍受上游 Gateway 原生 Gemini 路由限制而待补验：Carbon 经桥接与直连同一 Gateway 原生推理接口均返回 HTTP 502，Argon/Hydrogen/Neon 返回 HTTP 404，3.8 Flash 超时（Gateway 模型目录返回 HTTP 200）。待上游 Gemini 通道恢复后，按 6.2 节完成个人与项目规则、Skill、只读 MCP、两种审批决定、V2 热继承、按原会话 ID 恢复以及桌面并发对照。临时追加到 `~/.gemini/GEMINI.md` 的 V1 规则已在 `finally` 逐字节恢复，前后 SHA-256 一致。

## 7. 全阶段落地执行计划（WP1 → WP4）

本节是后续推进阶段一收口、阶段二落地、阶段三双向接续与阶段四透明展示的统一执行契约。

### 7.1 全局红线

1. 严禁修改、暂存或提交并行线程的 `docs/computer-use.md` 与 `docs/dsh-reuse-audit.md`（也不在 `docs/README.md` 新增 `computer-use.md` 索引）。
2. 严禁在任何日志、测试输出、临时文件或 Git 提交中打印或写入真实 API Key 与 OPL Gateway 凭据。
3. 严禁在 OPL DSH 内新建统一规则/Skill/MCP 配置层；坚持“模型归 OPL Gateway、工作流归各官方 Harness 自治”。
4. 所有对 `~/.gemini/`、`~/.codex/`、`~/.claude/` 的临时验收改动，必须在 `finally` 中恢复至验收前字节一致的原状，并清理 `/tmp` 临时脚本。
5. 每个 WP 提交前必须通过 `npm run typecheck`、`npm run build`、`npm test`。

### 7.2 分阶段工作包

#### WP1：阶段一真机验收与闭环（OPL Gateway + Gemini + Antigravity）

- 读取本机已有 OPL Gateway Gemini 端点与凭据，用真实 `agy` 经 `bridge.ts`（`OPL_AGY_SANDBOX=workspace` + `--settings {"modelProvider":"gemini"}` + `gemini-proxy.ts`，不走 Google 账号）执行端到端验收：
  1. 个人 `~/.gemini/GEMINI.md`（临时追加暗语 `OPL-PARITY-V1`，测完恢复）与项目 `AGENTS.md` 规则同时生效；
  2. 用户级 Skills 与 MCP 列表可见，且至少 1 个只读 MCP 工具真实返回结果；
  3. `workspace` 档位触发无害命令时，`agy acp` 发出真实 `session/request_permission`；核对 `options[].kind` 与 `rawInput` 字段是否完全匹配 `src/execution/host/harness.ts` `ask()`，分别验证「拒绝」与「允许一次」；
  4. 仅修改 `~/.gemini/GEMINI.md` 暗语为 `OPL-PARITY-V2`（不改 DSH 设置），新开会话验证热继承生效；
  5. 验证 `session/load` 按原 `acpSessionId` 恢复上下文成功，并核查与本机 Antigravity 目录并发访问无锁冲突。
- 实测若发现缺陷即修复源码并补单测，更新本文件第 6.3 节标记阶段一闭环，提交并推送 `origin main`。

#### WP2：阶段二验证、防覆盖核查与落地（Codex & Claude Code）

- 基于当前工作区已完成的阶段二改动（`codex.ts`、`claude.ts`、`native-harness-bridge.ts`、`adapter-registry.spec.ts`）：
  1. **重点核查 Codex `mcp_servers` 合并语义**：实测 `CODEX_HOME` 指向真实 `~/.codex` 时，在 `thread/start` / `thread/resume` 的 `config` 中传入 `mcp_servers: { 'opl-harness': ... }` 是**合并**还是**覆盖**用户 `~/.codex/config.toml` 中已有 MCP；若发生覆盖，改为键级增量追加并补回归单测。
  2. **核查 Codex 桌面随附运行时与独立 CLI 差异**：检查本机 Codex Desktop 随附运行时与 `codex app-server proxy` 能力，按轻量化原则确定发现/展示策略。
  3. **最小真实探针验收（走 OPL Gateway）**：验证 Codex 个人规则与既有 MCP 可见且至少 1 个只读 MCP 可调通、审批与沙箱边界不退化；若本机已安装 `claude`，验证 Claude Code 正常加载用户/项目 `CLAUDE.md` 与用户 MCP。
- 跑通全量 `npm run typecheck`、`npm run build`、`npm test`（含 `native-bridge.test.mjs`、`claude-bridge.test.mjs`、`native-bash.spec.ts`），更新本文件与 `docs/harness-adaptation.md`，提交并推送 `origin main`。

#### WP3：阶段三双向会话接续（按官方接口能力务实落地）

- 核查官方会话发现与恢复接口：Codex（`thread/list`、`thread/resume`、`thread/turns/list` 及活跃轮次检测）、Antigravity（`agy acp` 是否开放会话发现与跨端 `session/load`）、Claude Code（`@anthropic-ai/claude-agent-sdk` 按 `cwd` 列出会话与 `resume`）。
- 对有官方已验证接口的 Harness（优先 Codex，其次官方接口就绪的 Claude / Antigravity）实现最小闭环：
  1. 后端只读 RPC 按 `cwd` 列出可接续的本机官方桌面会话（标题、更新时间、原始会话 ID 摘要）；
  2. 用户选择后在 DSH 绑定其原生 external session ID，复用现有 `session/load` / `thread/resume` 衔接上下文；
  3. 并发冲突保护（fail-closed）：若目标会话正在另一端活跃执行，明确拒绝或提示等待，禁止静默抢占；
  4. 在现有会话/项目入口提供轻量“接续桌面会话”入口，不新增冗余一级导航。
- 对官方尚未开放发现接口的 Harness，如实在 SSOT 记录边界，不写私有磁盘解析黑魔法。补齐单测/集成测试，全绿提交并推送 `origin main`。

#### WP4：设置页透明展示与文档最终收口

- 在「执行引擎与组合」设置页为 Antigravity / Codex / Claude Code 透明展示只读元信息：命中的可执行文件路径、版本、当前生效配置来源（`~/.gemini`、`~/.codex`、`~/.claude` 或自定义环境变量）及已知能力差异，不新增配置编辑表单。
- 同步更新本文件、`docs/harness-adaptation.md`、`docs/model-harness-architecture.md`，以及（仅限已真机验收项）`README.zh-CN.md`。
- 跑通最终全量 `npm run typecheck`、`npm run build`、`npm test`，推送 `origin main`。

### 7.3 最终验收交付报告要求与当前落地进展

- **代码与契约落地状态（2026-12-01）**：
  - **WP1（Antigravity）**：真机已验证桥接启动、Gateway API Key 认证与模型选择；Gateway 原生推理因上游 502/404 待恢复后补验（见第 6.3 节），并在设置页补充 `~/.gemini/config/` 双端共享提示。
  - **WP2（Codex）**：官方独立 CLI `0.172.0` 通过真实 `CODEX_HOME=~/.codex` 创建临时线程。`thread/start` 在无覆盖项及传入 `mcp_servers.opl-harness` 两种情况下都返回用户 `AGENTS.md` 来源，保留 `readOnly` 与 `never` 审批策略，并列出同样的 9 个 Sentrux 和 5 个 OpenAI Developer Docs 工具；注入后 `search_openai_docs` 返回真实内容，Gateway 回合成功完成。
  - **WP2（Claude Code）**：官方 `2.1.333` 经原生桥接走 OPL Gateway 锁回校验：通过 SDK flag 级 `settings.env` 覆盖用户 `settings.json` 中的 `env`（防止 `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` 劫持路由），并在显式 `full-access` 下恢复 `Agent`/`Task` 原生子代理；同时官方 `CLAUDE.md` 与用户 MCP 继承已通过验证。本机实测 `OPL_TEST_CLAUDE_COMMAND=/Users/gaofeng/.local/bin/claude node --test tests/claude-bridge.test.mjs` 通过（`pass 2, fail 0, skipped 3` 仅 Windows 用例）。
  - **WP3（双向会话接续）**：已打通前后端完整闭环——后端新增 `desktop-sessions`（支持 Codex `thread/list` 与 Claude Agent SDK `listSessions`，并透传设置页配置的自定义 `command`；Antigravity 如实声明 `supported: false`）与 `bind-desktop-session`（校验空白对话、验证恢复并原子持久化，`activeWriterConflict` 在 `acp.ts` 映射为明确中文提示）；前端在聊天框「执行引擎」面板内新增按需展开的轻量 `DesktopSessionResumeGroup` 入口。本机只读实测 `listDesktopSessions` 成功发现 Codex（`opl-dsh` 工作区 3 条）与 Claude（`opl-gemini-companion` 工作区 2 条）会话，Antigravity 如实返回 `supported: false`。
  - **WP4（设置页透明展示与文档收口）**：已在 `HarnessInstallation`、`harness-registry.ts`、`HarnessSettings.tsx` 与中英文文案中为 Antigravity / Codex / Claude Code 增加结构化 `workflowInheritance` 与双语渲染（零新增配置表单，英文界面无混排中文）。
  - **全量构建与单测门禁**：`npm run format:check && npm run check:rpc && npm run check:boundaries && npm run typecheck && npm run build && npm test` 全绿通过（Vitest `219 passed | 12 skipped (231)`、`Tests 2818 passed | 122 skipped (2940)`；Node isolated `tests 87, pass 75, fail 0, skipped 12`，打包产物与校验和完整通过）。
- **完整验收交付要求**：执行完成后须输出结构化验收报告，包含：① 新增 Commit 链汇总及 `origin/main` 同步确认；② 全量 `typecheck` / `build` / `test` 精确计数；③ WP1/WP2/WP3 逐项真机实测证据；④ `git status` 洁净证明与 `~/.gemini/`、`~/.codex/`、`~/.claude/` 恢复确认。

