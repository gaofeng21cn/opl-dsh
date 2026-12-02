# OPL DSH 开发约定

> **冻结状态基线（2026-12-02）**：本仓库已于 [`v0.2.97`](https://github.com/gaofeng21cn/opl-dsh/releases/tag/opl-dsh-v0.2.97)（tag `opl-dsh-v0.2.97`）标注为**冻结参考基线**，对外推荐迁移至 [CrommaCode](https://github.com/CrommaAI/crommacode)（[官网](https://cromma.ai/code)）；仓库保持公开且不归档，已暂停自动发版与常规功能演进，仅在用户明确要求时进行维护或解冻。

本仓库是官方 DSH 桌面增强套件。只维护 OPL 插件、配置、协作 Skill 和一键安装器。开发依赖固定用于复现；用户安装通过官方桌面更新清单选取最新版本，Harness 核心复用官方包，不修改应用资源，不引入另一套 Agent 循环，不恢复旧 fork 的桌面壳或会话格式补丁。

- 只向 `gaofeng21cn/opl-dsh` 写入，不向 DeepSeek 上游提交。
- README 与新增用户文档以中文为主；描述已实现、已验证的行为。
- 修改前确认真实调用者与官方接口；Host 和 Client 分别严格类型检查。
- 第三方 PR 只是提案，合并前须核对用户确认的原始意图和当前默认路径。平台、模型与 Harness 扩展不得静默改变默认权限、串行化普通并发或缩小原生能力；修改 PR 内文档及通过 CI 不能代替产品必要性证据。默认行为变化须单独说明必要性，原默认路径与可选扩展路径分别验证。
- 官方能力优先：先确定用户需要的能力，再检查最新官方 DSH、官方插件及公开接口。官方已覆盖的任务使用官方实现与状态负责人；OPL 只补尚未覆盖的差异，不维护平行的 Agent、Bot、团队或原生权限状态。每次官方升级同步复查 `docs/dsh-reuse-audit.md` 的保留项；官方补齐后，在该次升级中验证真实调用链、切换调用者并退役重复实现，保留用户数据和设置。
- 新增或修改外部 Harness 适配时，按[外部 Harness 的本机工作环境](docs/model-harness-architecture.md#外部-harness-的本机工作环境)核对桌面配置复用、模型来源和实际任务的验收依据。
- 跨仓边界与已退役控制面（见 [OPL Flow 控制塔与桌面底部体验约定](docs/opl-flow-workbench-integration.md) 与 [官方 DSH 能力复用检查](docs/dsh-reuse-audit.md)）：`opl-dsh` 仅作为官方 DeepSeek Harness 的轻量化增强套件，不强依赖 `opld`。**严禁**在 `opl-dsh` 中实现、恢复或新增以下正式退役能力的相关 UI、RPC 或 CLI：Homebrew Tap 客户端管理、多安装切换、Action Rollback、Temporal `provider_*` 面板；**严禁**在本仓实现或接管 `OPL Link companion host`（由 OPL Studio `opl-host-core` 独占）以及 `opl-framework-bridge` 侧的桥接/非微信 `channel_access` 插件过滤逻辑。Framework v2 上游仅保留只读 `opl_base` 版本展示与 `source_refresh`，`opl-dsh` 读取的任何外部投影（如 `domain-agent-presets.ts`）必须保持严格只读，不得引入安装、切换或回滚写路径。
- Agent 中台定位与桌面工作流继承（见 [Agent 中台定位与桌面工作流继承](docs/agent-platform-positioning.md)）：`opl-dsh` 面向“以 OPL Gateway 为模型底座、等价平替各官方桌面 Agent 的本地 Agent 中台”演进。坚持**模型供给与工作流解耦**——模型、端点与凭据由 OPL Gateway（或用户选定来源）在单次会话注入，规则、Skills、MCP、Hooks 与信任状态由各官方 Harness 自行管理与继承，不在 DSH 内另建一套大一统配置层；演进以「OPL Gateway + Gemini + Antigravity Harness」为第一阶段起点，再横向推广至 Codex、Claude Code 等执行器。
- 并发写入与 Git 隔离遵循[并行写入与工作树](docs/parallel-writes.md)：不得只因会话使用相同目录就串行化任务，也不得新增进程内写锁、项目写队列或并行 Agent 循环。写任务优先使用官方 worktree；验收通过后按改动来源使用 Git 或官方 Forge 合入，不能由 OPL 绕过验收自动合并。
- 新增或吸收能力必须遵循[功能接入与 UI 成本判断](docs/development.md#功能接入与-ui-成本判断)：先限定当前功能真正要解决的用户任务，再检查官方 DSH、已安装第三方插件和现有 OPL 模块。优先复用已有能力，但必要的新模块、页面、导航或交互可以新增；目标是合理纳入，不是照单全收上游，也不是默认阻断新功能。
- 模型供应商及其凭据归模型来源入口，Harness 程序归执行引擎，模型与 Harness 的绑定归执行组合。增加供应商、模型、Harness 或执行程序本身不自动构成独立设置页的理由；如果它带来独立且重要的用户任务，应在已有 owner 中合理扩展，或在适合的信息层级新增入口。原版第三方插件需要保留完整管理能力时，由 OPL 做必要的入口与展示适配，不分叉其实现。
- 新增功能的 Issue 和 PR 应记录用户任务、复用候选、能力实现位置、唯一状态负责人和 UI 放置判断。新增页面、导航项、弹窗或交互本身不是问题，关键是与用户任务匹配、没有复制状态或配置，并说明总体认知成本的净变化。把专属组件移动到已有位置不等于复用交互，代码或插件边界也不应直接决定用户导航。
- 改动验证：`npm run typecheck`、`npm run build`、`npm test`。构建后才能运行 artifact 测试。
- 安装与运行变化必须用未修改的官方应用在隔离数据目录验收。真实模型调用不得把凭据写入日志、测试或仓库。
- 官方安装包按 SHA-512、Developer ID、Bundle ID 和版本校验；不得关闭 TLS 校验或篡改应用签名。
- 安装器只写套件拥有的文件；保留用户修改和旧数据。运行中的 profile 不可更新。
- 核心服务保留为 runtime peer。升级公开 API 后同时验证 Client 注册、RPC 参数、模型流和官方工具执行。
- `main` 是唯一长期维护主线；旧 fork 仅保留在 Git 历史及 `opl-baseline-20260925` 标签。
- 发布遵循 `docs/release-policy.md` 与 `docs/release-sop.md`：GitHub Actions 每日发现主线有未发布的增强层更新或修复时自动准备并发布新版，沿用用户持续授权，不等待手动触发；保留既有源码、双平台隔离资格与公开回读门禁。
