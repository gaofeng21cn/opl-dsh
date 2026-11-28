import { homedir } from 'node:os'
import { join } from 'node:path'
import { builtinHarnessPlugins, type HarnessSpecRegistration } from './harness-plugin.ts'

/**
 * Compatible upstream CLI versions pinned by official ACP adapter contracts.
 * Kept in this pure-metadata module so discovery, maintenance, update checks,
 * and adapter assembly read one source without circular runtime imports.
 */
export const PINNED_COMPATIBLE_RELEASES = {
  'kimi-code': '2.1.1',
  opencode: '1.19.0',
  kilo: '7.8.8',
  pi: '1.2.0',
  'qwen-code': '0.27.3',
} as const

function profileRoots(env: NodeJS.ProcessEnv): string[] {
  const homePath = env.HOMEDRIVE && env.HOMEPATH ? join(env.HOMEDRIVE, env.HOMEPATH) : undefined
  return [env.USERPROFILE, env.HOME, homePath, homedir()].filter(
    (value): value is string => !!value,
  )
}

function localAppDataPaths(env: NodeJS.ProcessEnv): string[] {
  return [env.LOCALAPPDATA, ...profileRoots(env).map((home) => join(home, 'AppData/Local'))].filter(
    (value): value is string => !!value,
  )
}

export const BUILTIN_HARNESS_SPECS: readonly HarnessSpecRegistration[] = [
  {
    id: 'dsh',
    definition: { id: 'dsh', name: 'DSH', kind: 'dsh', adapter: 'native-session' },
  },
  {
    id: 'codex',
    definition: { id: 'codex', name: 'Codex CLI', kind: 'acp', command: 'codex' },
    installation: {
      command: 'codex',
      website: 'https://developers.openai.com/codex/cli/',
      instructions:
        '已安装时使用官方 codex update；未安装时可一键使用 OpenAI 独立安装器，无需 Node.js。',
      installable: true,
    },
    knownRoots: (env) => {
      const [home = homedir()] = profileRoots(env)
      return [
        '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS',
        join(
          home,
          'Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS',
        ),
        ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Programs/codex')] : []),
        ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Programs/OpenAI/Codex/bin')] : []),
      ]
    },
    maintenance: {
      supportsSelfUpdate: true,
      installerUrl: {
        unix: 'https://chatgpt.com/codex/install.sh',
        windows: 'https://chatgpt.com/codex/install.ps1',
        environment: { CODEX_NON_INTERACTIVE: '1' },
      },
    },
    updateSource: {
      npmPackage: '@openai/codex',
    },
  },
  {
    id: 'claude',
    definition: { id: 'claude', name: 'Claude Code', kind: 'acp', command: 'claude' },
    installation: {
      command: 'claude',
      website: 'https://code.claude.com/docs/en/setup',
      instructions: '已安装时使用官方 claude update；未安装时可一键使用 Claude 官方安装器。',
      installable: true,
    },
    knownRoots: (env) => (env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Programs/Claude Code')] : []),
    maintenance: {
      supportsSelfUpdate: true,
      installerUrl: {
        unix: 'https://claude.ai/install.sh',
        windows: 'https://claude.ai/install.ps1',
      },
    },
    updateSource: {
      customUrl: () => 'https://downloads.claude.ai/claude-code-releases/latest',
    },
  },
  {
    id: 'grok-build',
    definition: { id: 'grok-build', name: 'Grok Build', kind: 'grok-build', adapter: 'acp-v1' },
    installation: {
      command: 'grok',
      website: 'https://grok.com/build',
      instructions: '使用 Grok Build 官方安装器安装或更新；安装后重新检测。',
      installerAvailableOnUpdate: true,
    },
    knownRoots: (env) => {
      const [home = homedir()] = profileRoots(env)
      return { prepend: [join(home, '.grok/bin')] }
    },
    maintenance: {
      supportsSelfUpdate: true,
    },
  },
  {
    id: 'antigravity',
    definition: { id: 'antigravity', name: 'Antigravity CLI', kind: 'acp', command: 'agy' },
    installation: {
      command: 'agy',
      website: 'https://antigravity.google/docs/getting-started?tab=cli',
      instructions:
        '使用官方 Antigravity CLI 安装器；Gemini 组合使用 OPL 分组凭据，无需 Google 登录。',
      installable: true,
      installerAvailableOnUpdate: true,
    },
    knownRoots: (env) => localAppDataPaths(env).map((root) => join(root, 'agy/bin')),
    maintenance: {
      supportsSelfUpdate: true,
      installerUrl: {
        unix: 'https://antigravity.google/cli/install.sh',
        windows: 'https://antigravity.google/cli/install.ps1',
      },
    },
    updateSource: {
      customUrl: (platform, arch) =>
        'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/' +
        (platform === 'win32' ? 'windows' : platform) +
        '_' +
        (arch === 'x64' ? 'amd64' : arch) +
        '.json',
    },
  },
  {
    id: 'opencode',
    definition: {
      id: 'opencode',
      name: 'OpenCode',
      kind: 'acp',
      command: 'opencode',
      adapter: 'acp-v1',
    },
    installation: {
      command: 'opencode',
      website: 'https://opencode.ai/docs/',
      instructions:
        '一键安装使用与当前 ACP 适配相同的官方 OpenCode npm 版本；需要已有 Node.js/npm，不能用当前 V2 安装器替代。',
      installable: true,
    },
    maintenance: {
      npmPackage: {
        packageName: 'opencode-ai',
        pinnedVersion: PINNED_COMPATIBLE_RELEASES.opencode,
      },
    },
    updateSource: {
      npmPackage: 'opencode-ai',
      usesPrivateUpdateDirectory: true,
    },
  },
  {
    // The official MiniMax Code CLI signs in with its own account; the suite never
    // supplies an OPL Gateway key for it.
    id: 'minimax-code',
    definition: {
      id: 'minimax-code',
      name: 'MiniMax Code',
      kind: 'acp',
      command: 'mcode',
      adapter: 'acp-v1',
    },
    installation: {
      command: process.platform === 'win32' ? 'mcode.cmd' : 'mcode',
      website: 'https://github.com/MiniMax-AI/minimax-code',
      instructions:
        '可使用 MiniMax 官方安装器安装 mcode；登录请在终端运行 mcode login，凭据由官方 CLI 自行保存与刷新。',
      installable: true,
    },
    knownRoots: (env) => {
      const home = env.USERPROFILE || env.HOME || homedir()
      return [
        env.MINIMAX_CODE_HOME ?? '',
        env.MCODE_INSTALL_DIR ?? '',
        join(home, '.minimax-code'),
        join(home, '.minimax-code/bin'),
      ].filter(Boolean)
    },
    maintenance: {
      installerUrl: {
        unix: 'https://filecdn.minimax.chat/public/install.sh',
        windows: 'https://filecdn.minimax.chat/public/install.ps1',
        supportsUpdate: true,
      },
    },
    updateSource: {
      npmPackage: '@minimax-ai/code',
      officialPath: (platform, home) =>
        join(home, '.minimax-code', platform === 'win32' ? 'mcode.cmd' : 'bin/mcode'),
    },
  },
  {
    id: 'kimi-code',
    definition: {
      id: 'kimi-code',
      name: 'Kimi Code',
      kind: 'acp',
      command: 'kimi',
      adapter: 'acp-v1',
    },
    installation: {
      command: 'kimi',
      website: 'https://github.com/MoonshotAI/kimi-code#install',
      instructions:
        '可使用 Kimi Code 官方独立安装器；Windows 首次运行前需要 Git for Windows，适配使用已验证的 CLI 版本。',
      installable: true,
    },
    knownRoots: (env) => {
      const [home = homedir()] = profileRoots(env)
      return [join(home, '.local/bin'), join(home, '.kimi-code/bin')]
    },
    maintenance: {
      versionedInstallerUrl: {
        unix: 'https://code.kimi.com/kimi-code/install.sh',
        windows: 'https://code.kimi.com/kimi-code/install.ps1',
        versionEnvVar: 'KIMI_VERSION',
        pinnedVersion: PINNED_COMPATIBLE_RELEASES['kimi-code'],
      },
    },
    updateSource: {
      officialPath: (platform, home) =>
        join(home, '.kimi-code', 'bin', platform === 'win32' ? 'kimi.exe' : 'kimi'),
      customUrl: () => 'https://code.kimi.com/kimi-code/latest',
    },
  },
  {
    id: 'qwen-code',
    definition: {
      id: 'qwen-code',
      name: 'Qwen Code',
      kind: 'acp',
      command: 'qwen',
      adapter: 'acp-v1',
    },
    installation: {
      command: 'qwen',
      website: 'https://github.com/QwenLM/qwen-code',
      instructions:
        '使用官方 Qwen Code npm 包安装已验证版本；需要已有 Node.js/npm，模型连接由 OFM 管理。',
      installable: true,
    },
    maintenance: {
      npmPackage: {
        packageName: '@qwen-code/qwen-code',
        pinnedVersion: PINNED_COMPATIBLE_RELEASES['qwen-code'],
      },
    },
    updateSource: {
      unsupportedReason: '当前适配要求固定版本',
    },
  },
  {
    id: 'pi',
    definition: {
      id: 'pi',
      name: 'Pi Coding Agent',
      kind: 'acp',
      command: 'pi',
      adapter: 'pi-rpc-v1',
    },
    installation: {
      command: 'pi',
      website: 'https://github.com/badlogic/pi-mono',
      instructions:
        '可使用官方 Pi Coding Agent npm 包安装已验证版本；需要已有 Node.js/npm，Windows 没有可确认的独立发行包。',
      installable: true,
    },
    maintenance: {
      npmPackage: {
        packageName: '@earendil-works/pi-coding-agent',
        pinnedVersion: PINNED_COMPATIBLE_RELEASES.pi,
        extraArgs: ['--ignore-scripts'],
      },
    },
    updateSource: {
      npmPackage: '@earendil-works/pi-coding-agent',
      usesPrivateUpdateDirectory: true,
      ignoreScriptsOnPrivateInstall: true,
    },
  },
  {
    id: 'kilo',
    definition: {
      id: 'kilo',
      name: 'Kilo Code',
      kind: 'acp',
      command: 'kilo',
      adapter: 'acp-v1',
    },
    installation: {
      command: 'kilo',
      website: 'https://github.com/Kilo-Org/kilocode',
      instructions:
        '可使用官方 Kilo Code npm 包安装已验证版本；需要已有 Node.js/npm，更新不会盲跟不兼容的 latest。',
      installable: true,
    },
    maintenance: {
      npmPackage: {
        packageName: '@kilocode/cli',
        pinnedVersion: PINNED_COMPATIBLE_RELEASES.kilo,
      },
    },
    updateSource: {
      npmPackage: '@kilocode/cli',
      usesPrivateUpdateDirectory: true,
    },
  },
  {
    id: 'vibe',
    definition: {
      id: 'vibe',
      name: 'Mistral Vibe',
      kind: 'acp',
      command: 'vibe-acp',
      adapter: 'acp-v1',
    },
    installation: {
      command: 'vibe-acp',
      website: 'https://github.com/mistralai/mistral-vibe/releases/tag/v3.0.4',
      instructions:
        '安装官方 Mistral Vibe 3.0.4，并登记 vibe-acp 的绝对路径；模型连接由 OFM 管理。',
    },
  },
]

builtinHarnessPlugins.registerSpecs(BUILTIN_HARNESS_SPECS)

export { builtinHarnessPlugins }
