# OPL DSH 发布约定

> [!IMPORTANT]
> **项目已冻结（Frozen baseline: `opl-dsh-v0.2.97`）**：自参考基线 [`OPL DSH v0.2.97`](https://github.com/gaofeng21cn/opl-dsh/releases/tag/opl-dsh-v0.2.97) 起项目进入冻结状态，仓库保持公开不归档，推荐迁移至 [CrommaCode](https://github.com/CrommaAI/crommacode)。已停用每日自动发布（`Stable release`）与插件自动发布（`Publish OPL DSH plugin`）工作流，`.opl-release.json` 已调整为 `manual`；GitHub Releases 仅保留 `opl-dsh-v0.2.97` 单一最终基线。下文保留原联合发布契约作为历史与恢复参考。

OPL DSH 使用一个联合稳定版本表示一套可安装组合。macOS arm64 与 Windows x64 必须使用同一官方 feed 版本并完成资格验收，任一平台失败都会阻断发布。版本号只递增，不复用，不在稳定渠道发布 `-rc`、`-beta` 或 nightly。

本页是发布合同，定义稳定版本的触发、身份、资产和更新边界。按时间顺序执行发布、回读和恢复时，使用[稳定发布 SOP](release-sop.md)；不要从 README、旧 Release Note 或历史命令推导当前流程。

## 每日自动发布

根目录 `.opl-release.json` 把本流程登记为 OPL 统一产品巡检的 `owner_schedule`，
并声明可接收 `opl-release` 的每日派发。接收端校验中央定时运行、派发 GitHub App
身份和控制运行 ID，版本准备、官方 feed 比较与发布均由本仓 Stable 工作流执行。
切换前，统一任务回读本仓发布结果，本仓定时入口负责触发。中央派发验收后，
将本仓变量 `OPL_RELEASE_CENTRAL_DAILY` 设为 `true`，本仓定时运行会跳过候选准备，
每日派发由 `opl-release` 执行。该变量只影响本仓 `schedule` 事件。

OPL DSH 是官方桌面的打包增强层，采用与 OPL 智能体相同的每日云端巡检发布策略。用户持续授权 GitHub Actions 在 `gaofeng21cn/opl-dsh` 内自动准备版本、提交主线、创建发布 tag、运行既有稳定发布工作流并公开合格资产，无需用户逐次手动触发或批准。

本仓定时入口启用期间，`.github/workflows/stable-release.yml` 每日北京时间 02:37 运行，GitHub 调度可能延迟。每次运行检查 `main` 与最新公开稳定 tag 之间的增强层改动，同时读取官方 macOS arm64、Windows x64 更新清单，并与最新公开联合清单的官方版本比较。插件源码、配置、协作 Skill、安装器、构建入口和依赖有未发布更新或修复，或官方 feed 版本发生变化时，自动递增 OPL patch 版本并生成中文发布说明；当仓变量 `OPL_RELEASE_BOOTSTRAP_ONLY=true` 时，联合发布准备只对安装引导路径（`installer/`、`package.mjs`、`install.sh`、`install.ps1`、`scripts/official-desktop-feeds.mjs`）或官方桌面 feed 版本变化重打完整 DMG/EXE，日常插件更新改由轻量 npm 轨道承担。上游单独更新也会重新构建；两份 feed 必须解析成功且版本相同，发布全过程使用准备阶段冻结的版本。开发 API 依赖仍按实际接口需要维护。维护者已准备的更高稳定版本和对应说明予以沿用。只有文档、测试、发布流程或 Homebrew 派生元数据变化，且官方版本也未变化时跳过，不制造空版本。

## 纯插件轻量 npm 发布轨道

`.github/workflows/publish-plugin.yml` 负责纯插件包 `@one-person-lab/dsh-opl`（包含 `engines.dsh` 与纯跨平台 Skill 副本）的轻量发布：推送 `main` 涉及插件/构建路径或手动触发时，在 `ubuntu-latest` 运行类型、边界、格式、构建与全部测试并通过 `scripts/publish-npm-plugin.mjs` 执行预检（入口完整性、SemVer、非零二进制拦截与幂等版本检查）。配置 `NPM_TOKEN` Secret 或启用 `OPL_NPM_TRUSTED_PUBLISHING=true`（OIDC Trusted Publishing）后自动正式发布（未发布版本发往 `latest`，已发布版本号的 `main` 推送发往 `<nextPatch>-main.<timestamp>.<sha>` 的 `next` tag）；未配置发布凭据前自动降级为 `--dry-run` 预检。完整联合稳定发版在公开 GitHub Release 后亦通过幂等 `publish-npm` 任务（需开启对应仓变量或凭据）同步发布到 npm。

官方版本比较使用 GitHub Latest 中经资产摘要校验的 `release-manifest.json`，不解析 Release Note 作为版本依据。任一 feed 读取失败、字段无效、两平台版本不一致或冻结版本发生变化时停止准备、打包和发布。新候选的 annotated tag 固定两平台共同版本；打包和发布再次核对实时 feed。上游在未完成候选期间变化时，从主线准备新的 OPL patch，保留旧 tag；显式恢复旧 tag 时若官方版本已变化则拒绝混用。

检查后直接在同一工作流内打包、双平台验收、公开发布、资产回读和 Homebrew 跟随。未公开的候选已有 canonical tag 且产品源码无需改变时续作该版本，不分配新版本、不覆盖 tag 或公开资产。若验收确认必须修改产品代码，保留失败候选的 tag 与证据，为修正后的产品递增版本并建立新 tag；不把新产品字节写入旧候选身份。版本准备与人工 tag 发布共享同一串行组；主线竞争、认证、源码或资格检查失败时明确报告断点，保留上一个可用 Release。手动触发 `main` 可立即执行一次同样的检查；选择 canonical tag 可恢复该候选。

DSH 与 OPL App Stable/Nightly 共用 [Framework 发布说明策略](https://github.com/gaofeng21cn/one-person-lab/blob/main/scripts/release-note-writer/policy.json)及同目录调用实现。中央主线修改自动影响下一次准备，单次准备固定中央提交与配置摘要，已冻结正文不追新；中文提示词、结构校验与机械正文仍归本仓，共享代码不进入增强包。共享源码下载或校验失败直接使用机械说明。当前自动 Release Note 按四个入口顺序生成：先由 Copilot CLI 使用 `--model auto` 与 Actions 自带 `GITHUB_TOKEN` 撰写中文用户说明；额度不足、认证、安装、调用或结果校验失败时，降级到 OPL App 已使用的 Gateway 接口的 `deepseek-flash`，失败后再调用 `gpt-6-luna`；仍失败时，根据本次提交标题生成不超过三项的概述，并保留完整原始改动记录，不对提交标题作语义推断。模型只读取本次公开 Git 证据，不执行工具；正文标注最终生成方式，工作流记录尝试顺序，维护者已准备的说明不覆盖。Copilot 消耗仓库所有者的包含额度，不承诺无限免费，不自动开启额外付费预算。Gateway 凭据保存在仓库 Secret `OPL_RELEASE_NOTES_CODEX_API_KEY`，不进入源码、日志、Copilot 子进程或发布资产。输入超过写作预算时直接生成机械说明。Release Note 的模型质量或可用性不构成发布阻断项；资格与版本事实由发布工作流填入，模型不得代替验收证据。

每日触发改变的是发布时机与授权，不取消官方签名、摘要、隔离运行和平台资格验收。macOS 与 Windows 资格都是稳定发布硬门槛；任一平台失败或缺失证据都会停止发布。只使用已进入主线的 OPL 增强实现；未合并提案不会直接发布。官方上游更新必须先确认两平台 feed 版本一致，再进入双平台验收。

续作优先复用同一冻结源码、双端官方清单与打包步骤产生的 Actions 产物。通过的单端证据还须对应同一候选产物和验收输入，发布前再次验证两端证据与实时清单。Cask 同步从经过公开回读的 Latest 读取版本和摘要，以最新主线为基线，可独立补跑。

Windows 共享测试按单 worker 执行，保留测试截止时间。资格步骤尚未执行时不上传资格证据；资格失败时尽量保留已有诊断，缺文件只作警告以保留原始断点；资格成功时缺少证据仍报错并阻断发布。

## 命名

- Git tag：`opl-dsh-v<OPL版本>`，例如 `opl-dsh-v0.2.18`。
- Release 名称：`OPL DSH v<OPL版本>`。
- Release channel：GitHub stable release，`draft=false`、`prerelease=false`、`latest=true`。
- GitHub Release 名称作为页面标题，Release Note 正文不再重复该标题；正文顺序固定为：联合版本、官方 DSH 版本、变更、验证、已知限制、升级方式。

每个稳定 Release 必须同时提供 `release-manifest.json`、`OPL-DSH-Enhancements.zip`、macOS DMG、Windows EXE、`SHA256SUMS` 和官方兼容验收记录。`release-manifest.json` 是 DSH 与 OPL 版本配对的权威清单，要求 tag、清单、增强资产摘要和构建产物彼此一致。

## 联合版本

`releaseVersion` 与 `enhancement.version` 相同，`official.version` 记录两平台共同的冻结版本；`official.feeds` 分别记录 macOS 与 Windows 的路径和摘要，并要求两者版本相同。官方桌面仍由 DeepSeek 更新清单负责下载和签名校验，OPL 安装器不修改官方应用资源。官方版本变化必须先完成双平台隔离资格验收，再生成新的联合 Release。

## 自动更新

OPL Host 启动后异步检查 GitHub `releases/latest`，随后每六小时检查一次；用户可在通用设置关闭自动检查、手动检查或改为仅提醒。默认策略自动下载兼容增强包。待更新计划出现时，Host 启动一次性后台 watcher，预留官方 Desktop 的 profile 初始化锁并等待 Host、Electron 和该官方应用退出；所有 profile 停止且计划摘要未变后才安装。更新器校验 stable channel、canonical tag、release manifest、GitHub 资产摘要、增强包摘要和逐文件清单；失败保留安装和更新计划。watcher 不常驻，不注册服务或计划任务，也不主动退出应用。

从 macOS 的 Dock 或 Finder 打开的官方桌面，可以在任务空闲时从应用内更新并重启。更新器请求 macOS 正常退出应用，确认 Host 完成清理后安装增强包，再通过系统打开同一个官方桌面。

本地验收候选仍可检查新版本，但只有用户显式准备后才替换。延后更新要求原安装、目标包及清单声明 `updateProtocolVersion: 2`，且官方桌面版本完全一致；缺少协议声明或版本不同则使用完整安装包。

增强插件加载后即可检查更新：当当前 profile 通过 npm registry（`bundle.update === 'registry'`）安装 `@one-person-lab/dsh-opl` 时，Host 更新服务优先通过官方 `dsh-plugin-manager`（`listVersions` / `updateBundle`）完成发现、原生 `engines.dsh` 兼容性拦截与增量升级（HMR 下热生效，无 HMR 时写入磁盘等待重启生效，不启用旧版退出后 watcher）；使用离线增强包安装或 `OPL_SUITE_INSTALL_SOURCE=archive` 的存量 profile 继续沿用原有的 GitHub Latest 增强 ZIP 退出后更新链路，两者共存且共用统一设置与状态接口。安装器在非本地候选与非离线验收模式下优先尝试 `--registry-spec @one-person-lab/dsh-opl@<version>`，失败时自动无损回退随包离线 `.tgz`。官方桌面自身继续按 DeepSeek 原生机制更新，OPL 不修改官方签名资源。

## 历史清理

默认保留历史 Release 与发布 tag，发布新版本只更新 Latest 指针，不自动清理旧版本。清理是独立维护操作，仅在用户明确要求并指定范围时执行，不是发布完成条件。删除前保存 release/tag 元数据和资产摘要；源码提交和本地安装回执仍保留用于追溯。

公开回读、Homebrew 跟随、失败恢复和发布前后清单见[稳定发布 SOP](release-sop.md)。
