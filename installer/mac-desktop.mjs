/** Use Launch Services and AppKit for the signed app opened from Finder or the Dock. */
import { execFile, spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const appKit = `
  ObjC.import('AppKit')
  function run([pid, bundle, quit]) {
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(pid))
    if (app.isNil() || app.terminated || ObjC.unwrap(app.bundleIdentifier) !== 'com.deepseek.dsh')
      return false
    if (ObjC.unwrap(app.bundleURL.path.stringByResolvingSymlinksInPath) !== bundle)
      return false
    return quit === 'true' ? app.terminate : true
  }
`

/** Identify and optionally quit every running instance of one signed app bundle. */
export async function runningMacDesktopPids(application, { quit = false } = {}) {
  const script = `
    ObjC.import('AppKit')
    function run([bundle, quit]) {
      const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.deepseek.dsh')
      const pids = []
      for (let index = 0; index < apps.count; index++) {
        const app = apps.objectAtIndex(index)
        if (app.terminated || ObjC.unwrap(app.bundleURL.path.stringByResolvingSymlinksInPath) !== bundle) continue
        if (quit === 'true' && !app.terminate) throw Error('macOS 未接受退出请求')
        pids.push(app.processIdentifier)
      }
      return JSON.stringify(pids)
    }
  `
  const { stdout } = await run(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', script, await realpath(application), String(quit)],
    { timeout: 5000 },
  )
  return JSON.parse(stdout)
}

/** Identify the app by its live Host parent, registered bundle and supported launch arguments. */
export async function macDesktopIdentity(application, hostPid) {
  if (process.platform !== 'darwin' || !Number.isSafeInteger(hostPid) || hostPid <= 1) return null
  const bundle = await realpath(application)
  const { stdout: parent } = await run('/bin/ps', ['-p', String(hostPid), '-o', 'ppid='])
  const desktopPid = Number(parent.trim())
  if (!Number.isSafeInteger(desktopPid) || desktopPid <= 1) return null
  const { stdout } = await run(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', appKit, String(desktopPid), bundle, 'false'],
    { timeout: 5000 },
  )
  if (stdout.trim() !== 'true') return null
  const executable = join(bundle, 'Contents/MacOS/DeepSeek Harness')
  const { stdout: command } = await run('/bin/ps', [
    '-ww',
    '-p',
    String(desktopPid),
    '-o',
    'command=',
  ])
  const line = command.trimEnd()
  if (line === executable) return { desktopPid, userDataDir: null }
  const prefix = executable + ' --user-data-dir='
  const userDataDir = line.startsWith(prefix) ? line.slice(prefix.length) : ''
  return isAbsolute(userDataDir) && !/\s-/u.test(userDataDir) ? { desktopPid, userDataDir } : null
}

/** Request the standard macOS quit action without signaling or forcing the process. */
export async function quitMacDesktop(application, desktop) {
  const current = await macDesktopIdentity(application, desktop.hostPid)
  if (current?.desktopPid !== desktop.desktopPid || current.userDataDir !== desktop.userDataDir)
    throw Error('当前 macOS 桌面已变化')
  const { stdout } = await run(
    '/usr/bin/osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      appKit,
      String(desktop.desktopPid),
      await realpath(application),
      'true',
    ],
    { timeout: 5000 },
  )
  if (stdout.trim() !== 'true') throw Error('macOS 未接受退出请求')
}

export async function reopenMacDesktop({ application, profileHome, desktop }) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(
    '/usr/bin/open',
    [
      ...(desktop.userDataDir ? ['-n'] : []),
      '-a',
      application,
      '--env',
      'DSH_HOME=' + profileHome,
      ...(desktop.userDataDir ? ['--args', '--user-data-dir=' + desktop.userDataDir] : []),
    ],
    { env, stdio: 'ignore' },
  )
  await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(Error('无法重新打开 macOS 桌面')),
    )
  })
  return { pid: child.pid, method: 'launch-services' }
}
