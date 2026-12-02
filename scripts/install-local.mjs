import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import semver from 'semver'
import { runningMacDesktopPids } from '../installer/mac-desktop.mjs'
import { syncCodexSkill } from '../src/suite/skill-sync.ts'

const root = resolve(import.meta.dirname, '..')
const output = process.env.OPL_DIST_DIR ? resolve(process.env.OPL_DIST_DIR) : join(root, 'dist')
const installer = join(output, 'OPL DSH 一键安装')

export function parseLocalArgs(argv = process.argv.slice(2)) {
  const parsed = parseArgs({
    args: argv,
    options: {
      help: { type: 'boolean', short: 'h', default: false },
      app: { type: 'string' },
      'suite-root': { type: 'string' },
      home: { type: 'string' },
      'skip-build': { type: 'boolean', default: false },
      'no-launch': { type: 'boolean', default: false },
      restart: { type: 'boolean', default: false },
      link: { type: 'boolean', default: false },
      registry: { type: 'string' },
    },
    strict: true,
  })
  return { ...parsed.values, positionals: parsed.positionals }
}

export function defaultPaths({
  platform = process.platform,
  env = process.env,
  homeDir = homedir(),
  suiteRootOverride,
} = {}) {
  const windows = platform === 'win32'
  const suiteRoot =
    suiteRootOverride ||
    env.OPL_SUITE_ROOT?.trim() ||
    (windows
      ? join(env.APPDATA ?? join(homeDir, 'AppData/Roaming'), 'OPL DSH Suite')
      : join(homeDir, 'Library/Application Support/OPL DSH Suite'))
  const profileHome =
    env.OPL_DSH_HOME?.trim() ||
    env.DSH_HOME?.trim() ||
    (windows ? join(env.USERPROFILE ?? homeDir, '.dsh') : join(homeDir, '.dsh'))
  let app = env.OPL_DSH_APP?.trim()
  if (!app && !windows) {
    const candidates = [
      join(homeDir, 'Applications/DeepSeek Harness.app'),
      '/Applications/DeepSeek Harness.app',
    ]
    app = candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]
  }
  if (!app && windows) {
    const receiptCandidates = [
      join(suiteRoot, 'installation.json'),
      join(profileHome, 'opl-dsh/installation.json'),
    ]
    for (const receipt of receiptCandidates) {
      try {
        const value = JSON.parse(readFileSync(receipt, 'utf8'))
        if (typeof value.app === 'string' && value.app) {
          app = value.app
          break
        }
      } catch {}
    }
    app ??= join(env.LOCALAPPDATA ?? join(homeDir, 'AppData/Local'), 'Programs/DeepSeek Harness')
  }
  return { app: resolve(app), suiteRoot: resolve(suiteRoot), home: resolve(profileHome) }
}

export function validateOfficialCompatibility(officialVersion, enginesRange) {
  if (!semver.valid(officialVersion))
    throw new Error(`官方桌面版本不是合法 SemVer：${officialVersion}`)
  if (typeof enginesRange !== 'string' || !enginesRange.trim() || !semver.validRange(enginesRange))
    throw new Error(`插件 engines.dsh 不是合法范围：${enginesRange}`)
  if (!semver.satisfies(officialVersion, enginesRange, { includePrerelease: true }))
    throw new Error(
      `官方桌面需满足 ${enginesRange}，当前版本为 ${officialVersion}，请先升级官方桌面`,
    )
  return true
}

export function buildInstallCommand({
  executable,
  app,
  home,
  suiteRoot,
  installerPath,
  registry,
  noLaunch,
}) {
  const args = [join(installerPath, 'install.mjs'), app, suiteRoot, installerPath]
  if (registry) args.push('--registry-spec', registry)
  else args.push('--local-candidate')
  if (noLaunch) args.push('--no-launch')
  return {
    command: executable,
    args,
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      NODE_USE_SYSTEM_CA: '1',
      OPL_DSH_HOME: home,
      DSH_HOME: home,
      OPL_LOCAL_INSTALL_OFFLINE: registry ? '0' : '1',
    },
  }
}

function executableFor(app) {
  return process.platform === 'win32'
    ? join(app, 'DeepSeek Harness.exe')
    : join(app, 'Contents/MacOS/DeepSeek Harness')
}

function readOfficialVersion(app) {
  if (process.platform === 'darwin') {
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'pipe' })
    const detailResult = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', app], {
      encoding: 'utf8',
    })
    const details = `${detailResult.stdout ?? ''}\n${detailResult.stderr ?? ''}`
    if (
      detailResult.status !== 0 ||
      !/^TeamIdentifier=NAN929V4UM$/mu.test(details) ||
      !/^Identifier=com\.deepseek\.dsh$/mu.test(details)
    )
      throw new Error('官方桌面签名或 Bundle ID 不符合要求')
    return execFileSync(
      '/usr/bin/plutil',
      [
        '-extract',
        'CFBundleShortVersionString',
        'raw',
        '-o',
        '-',
        join(app, 'Contents/Info.plist'),
      ],
      { encoding: 'utf8' },
    ).trim()
  }
  return execFileSync(
    executableFor(app),
    [
      '-e',
      'process.stdout.write(require(process.argv[1]).version)',
      join(app, 'resources/app.asar/package.json'),
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_USE_SYSTEM_CA: '1' },
    },
  ).trim()
}

function run(command, args, env, cwd = root) {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`安装命令失败，退出码 ${result.status}`)
}

function runningPid(home) {
  try {
    const binding = JSON.parse(readFileSync(join(home, 'profiles/desktop/control.json'), 'utf8'))
    if (!Number.isSafeInteger(binding.pid) || binding.pid <= 1)
      throw new Error('无法核验 desktop profile 的进程编号')
    return alive(binding.pid) ? binding.pid : null
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error.code === 'ESRCH') return false
    throw error
  }
}

async function desktopPids(app, quit = false) {
  if (process.platform === 'darwin') return runningMacDesktopPids(app, { quit })
  const stdout = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:OPL_LOCAL_DSH_EXE -and $_.MainWindowHandle -ne 0 } | ForEach-Object { if ($env:OPL_LOCAL_DSH_QUIT -eq '1' -and -not $_.CloseMainWindow()) { throw '无法请求退出桌面' }; $_.Id }`,
    ],
    {
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        OPL_LOCAL_DSH_EXE: executableFor(app),
        OPL_LOCAL_DSH_QUIT: quit ? '1' : '0',
      },
    },
  )
  return stdout
    .trim()
    .split(/\s+/u)
    .map(Number)
    .filter((pid) => Number.isSafeInteger(pid) && pid > 1)
}

async function ensureDesktopStopped(app, home, restart) {
  const pids = await desktopPids(app)
  const profilePid = runningPid(home)
  if (!pids.length && !profilePid) return
  if (!restart || !pids.length)
    throw new Error('官方桌面或目标 profile 正在运行，请先退出官方桌面或加 --restart')
  await desktopPids(app, true)
  for (let index = 0; index < 80; index++) {
    if (!pids.some(alive) && !runningPid(home)) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('官方桌面未能优雅退出')
}

async function linkLocal({ app, home, suiteRoot, noLaunch }) {
  const executable = executableFor(app)
  run(
    executable,
    [join(installer, 'profile.cjs'), app, home, '--link-local', join(output, 'package')],
    {
      ELECTRON_RUN_AS_NODE: '1',
      NODE_USE_SYSTEM_CA: '1',
      OPL_DSH_CLI_PROFILE: undefined,
    },
  )
  await syncCodexSkill({ sourceRoot: join(output, 'package/skill'), logger: console }).catch(
    (error) => console.warn(`Codex Skill 自同步失败：${error.message}`),
  )
  if (noLaunch) return
  const env = { ...process.env, DSH_HOME: home, NODE_USE_SYSTEM_CA: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const args = ['--user-data-dir=' + join(suiteRoot, 'electron')]
  const child = spawn(executable, args, { env, detached: true, stdio: 'ignore' })
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  child.unref()
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseLocalArgs(argv)
  if (options.help) {
    console.log(
      'OPL DSH 本机直装\n\n用法：npm run install:local [选项]\n\n--app <path>       官方 DeepSeek Harness 路径\n--suite-root <path>安装器数据目录\n--home <path>      DSH profile 目录\n--skip-build       跳过 npm run build\n--no-launch        安装后不启动官方桌面\n--restart          运行中的桌面先优雅退出\n--link             将 dist/package 以 link: 方式加入 desktop profile\n--registry <spec>  强制用 npm registry spec 安装\n--help             显示本说明',
    )
    return 0
  }
  if (process.platform !== 'darwin' && process.platform !== 'win32')
    throw new Error('本机直装支持 macOS 和 Windows')
  if (options.link && options.registry !== undefined)
    throw new Error('--link 与 --registry 不能同时使用')
  if (
    options.registry !== undefined &&
    !/^@one-person-lab\/dsh-opl(?:@[0-9A-Za-z.+-]+)?$/u.test(options.registry)
  )
    throw new Error('--registry 需要 @one-person-lab/dsh-opl 的 npm spec')
  const paths = defaultPaths({ suiteRootOverride: options['suite-root'] })
  const requestedApp = resolve(options.app ?? paths.app)
  if (!statSync(requestedApp, { throwIfNoEntry: false })?.isDirectory())
    throw new Error(`找不到官方桌面：${requestedApp}`)
  const app = realpathSync(requestedApp)
  const suiteRoot = paths.suiteRoot
  const home = resolve(options.home ?? paths.home)
  const officialVersion = readOfficialVersion(app)
  const manifestPath = join(output, 'package/package.json')
  if (!options['skip-build']) run(process.execPath, ['build.mjs'], {}, root)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  validateOfficialCompatibility(officialVersion, manifest.engines?.dsh)
  await ensureDesktopStopped(app, home, options.restart)
  if (options.link) {
    await linkLocal({ app, home, suiteRoot, noLaunch: options['no-launch'] })
    console.log('已链接本地插件。运行 npm run build 后重启 DSH 即可生效。')
    return 0
  }
  const install = buildInstallCommand({
    executable: executableFor(app),
    app,
    home,
    suiteRoot,
    installerPath: installer,
    registry: options.registry,
    noLaunch: options['no-launch'],
  })
  run(install.command, install.args, install.env)
  return 0
}

if (import.meta.main) {
  try {
    process.exitCode = await main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
