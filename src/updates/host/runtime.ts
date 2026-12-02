/** Access only the current profile's installation receipt and updater-owned files. */
import { readFile, stat, unlink } from 'node:fs/promises'
import writeFileAtomic from 'write-file-atomic'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { installationPaths } from '../../../installer/installation-paths.mjs'
import type { Context } from '@deepseek-ai/cordis'
import {
  errorForFailure,
  validFailure,
  type InstalledUpdateIdentity,
  type UpdateOperations,
} from './controller.ts'
import type { OplUpdatePolicy, OplUpdateRelease, OplUpdateStatus } from '../contracts.ts'
import { defaultUpdatePolicy, storedUpdatePolicy } from './idle.ts'
import type {} from './runtime-admission.ts'
import { createRegistryUpdater, registryBundleEnabled } from './registry-updater.ts'

interface Installed extends InstalledUpdateIdentity {
  suiteRoot: string
  app: string
  release: string
  suiteSha256: string
  profileHome: string
  skillDir: string
}
interface Updater {
  readOfficialVersion(application: string): string
  checkRelease(
    current: InstalledUpdateIdentity,
    options: { signal: AbortSignal },
  ): Promise<{ release: OplUpdateRelease | null }>
  readPreparedUpdate(
    root: string,
    officialVersion?: string,
  ): Promise<{ version: string; preparedAt: string } | null>
  prepareUpdate(
    root: string,
    app: string,
    options: { signal: AbortSignal; expectedVersion: string },
  ): Promise<unknown>
  cancelPreparedUpdate(root: string): Promise<void>
  preparedUpdateNeedsReplacement(root: string): Promise<boolean>
}

interface MacDesktop {
  desktopPid: number
  userDataDir: string | null
}

interface MacUpdateRunner {
  inspectMacDesktop(
    application: string,
    profileHome: string,
    hostPid: number,
  ): Promise<{ available: boolean; otherProfile?: boolean; desktop?: MacDesktop }>
  prepareUnattendedTransaction(input: {
    root: string
    application: string
    profileHome: string
    desktop: MacDesktop & { origin: 'macos'; hostPid: number }
  }): Promise<{ id: string; nonce: string; ownerPid: number }>
  launchUpdateRunner(
    root: string,
    lease: { id: string; nonce: string; ownerPid: number },
  ): Promise<unknown>
}

/** Preserve a failed launch for its current pending plan, including after a cache reset. */
export function restoreLaunchFailure(
  stored: unknown,
  outcome: unknown,
  pending: { preparedAt: string } | null,
  current: InstalledUpdateIdentity,
): unknown {
  if (!outcome || typeof outcome !== 'object' || !pending) return stored
  const result = outcome as { state?: unknown; checkedAt?: unknown; failure?: unknown }
  if (result.state !== 'deferred' || typeof result.checkedAt !== 'string') return stored
  const failedAt = Date.parse(result.checkedAt)
  const preparedAt = Date.parse(pending.preparedAt)
  if (!Number.isFinite(failedAt) || !Number.isFinite(preparedAt) || failedAt < preparedAt)
    return stored
  const failure = validFailure(result.failure)
    ? result.failure
    : { stage: 'apply' as const, reason: 'unknown' as const }
  const row = stored && typeof stored === 'object' ? (stored as Partial<OplUpdateStatus>) : {}
  return {
    ...(row.installedVersion === current.suiteVersion &&
    row.officialVersion === current.officialVersion
      ? row
      : {}),
    installedVersion: current.suiteVersion,
    officialVersion: current.officialVersion,
    error: errorForFailure(failure),
    failure,
  }
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError)
      return null
    throw error
  }
}

/** The installed release owns its matching installer implementation. */
function suiteUpdateOperations(ctx: Context): UpdateOperations {
  let armed: string | undefined
  const installation = async (): Promise<Installed> => {
    const profile = dshHomePath()
    return installationPaths(
      JSON.parse(await readFile(join(profile, 'opl-dsh/installation.json'), 'utf8')),
      { profileHome: profile },
    ) as Installed
  }
  const updater = async (installed: Installed): Promise<Updater> =>
    (await import(pathToFileURL(join(installed.release, 'update.mjs')).href)) as Updater
  const macRunner = async (installed: Installed): Promise<MacUpdateRunner> =>
    (await import(
      pathToFileURL(join(installed.release, 'update-runner.mjs')).href
    )) as MacUpdateRunner
  const nativeDesktop = async (installed: Installed) =>
    process.platform === 'darwin'
      ? (await macRunner(installed)).inspectMacDesktop(
          installed.app,
          installed.profileHome,
          process.pid,
        )
      : undefined
  let versionCache: { key: string; version: string } | undefined
  const actualInstallation = async (): Promise<Installed> => {
    const receipt = await installation()
    if (process.platform !== 'win32' && process.platform !== 'darwin')
      return { ...receipt, source: 'suite' }
    const archive = join(
      receipt.app,
      process.platform === 'win32' ? 'resources' : 'Contents/Resources',
      'app.asar',
    )
    const file = await stat(archive, { bigint: true })
    const key = [archive, file.ino, file.size, file.ctimeNs, file.mtimeNs].join(':')
    if (versionCache?.key !== key)
      versionCache = { key, version: (await updater(receipt)).readOfficialVersion(receipt.app) }
    return { ...receipt, officialVersion: versionCache.version, source: 'suite' }
  }
  const desktop = async (
    installed: Installed,
    method: string,
    input: object = {},
  ): Promise<unknown> => {
    const bridge = (await import(
      pathToFileURL(join(installed.release, 'desktop-update.mjs')).href
    )) as {
      requestDesktopUpdate(
        root: string,
        identity: object,
        method: string,
        input: object,
      ): Promise<unknown>
    }
    return bridge.requestDesktopUpdate(installed.suiteRoot, installed, method, {
      ...input,
      hostPid: process.pid,
    })
  }
  return {
    installed: actualInstallation,
    automatic: () => {
      const value = ctx.settings.describe().find((entry) => entry.ns === 'opl-suite')?.value as
        { updateAutomatic?: boolean } | undefined
      return value?.updateAutomatic !== false
    },
    saveAutomatic: (enabled) => ctx.settings.update('opl-suite', { updateAutomatic: enabled }),
    policy: () => {
      const value = ctx.settings
        .describe({ redactSecrets: true })
        .find((entry) => entry.ns === 'opl-suite')?.value as
        { updatePolicy?: unknown; updatePolicyChosen?: unknown } | undefined
      return value === undefined ? { ...defaultUpdatePolicy } : storedUpdatePolicy(value)
    },
    savePolicy: (policy: OplUpdatePolicy) =>
      ctx.settings.update('opl-suite', { updatePolicy: policy, updatePolicyChosen: true }),
    inspect: async () => {
      if (!(await ctx.oplUpdateRuntime.inspect())) return 'busy'
      const current = await installation()
      try {
        const native = await nativeDesktop(current)
        const state =
          native?.desktop || native?.otherProfile
            ? native
            : ((await desktop(current, 'inspect')) as {
                available: boolean
                otherProfile?: boolean
              })
        if (state.otherProfile) return 'other-profile'
        return state.available ? null : 'desktop-unavailable'
      } catch {
        return 'desktop-unavailable'
      }
    },
    handoff: async () => {
      const release = await ctx.oplUpdateRuntime.freeze()
      try {
        const current = await installation()
        const native = await nativeDesktop(current)
        if (native?.otherProfile) throw Error('仍有其他工作区正在运行')
        if (native?.desktop) {
          const runner = await macRunner(current)
          const lease = await runner.prepareUnattendedTransaction({
            root: current.suiteRoot,
            application: current.app,
            profileHome: current.profileHome,
            desktop: { ...native.desktop, origin: 'macos', hostPid: process.pid },
          })
          ctx.oplUpdateRuntime.shutdownTarget({ root: current.suiteRoot, ...lease })
          await runner.launchUpdateRunner(current.suiteRoot, lease)
        } else {
          const value = (await desktop(current, 'prepare')) as { id: string; nonce: string }
          if (!value || !/^[a-f0-9-]{36}$/.test(value.id) || !/^[a-f0-9-]{36}$/.test(value.nonce))
            throw Error('Invalid update handoff')
          ctx.oplUpdateRuntime.shutdownTarget({ root: current.suiteRoot, ...value })
          await desktop(current, 'handoff', { id: value.id, transactionNonce: value.nonce })
        }
        const guard = setTimeout(() => {
          release()
          ctx.oplUpdateRuntime.failed()
        }, 65_000)
        guard.unref()
        ctx.effect(() => () => clearTimeout(guard))
      } catch (error) {
        release()
        throw error
      }
    },
    load: async () => {
      const installed = await actualInstallation()
      const stored = await readJson(join(installed.suiteRoot, 'update-status.json'))
      const outcome = await readJson(join(installed.suiteRoot, 'enhancement-update.json'))
      let pending
      try {
        pending = await (
          await updater(installed)
        ).readPreparedUpdate(installed.suiteRoot, installed.officialVersion)
      } catch {
        return stored
      } // The controller reports malformed pending plans separately.
      return restoreLaunchFailure(stored, outcome, pending, installed)
    },
    save: async (status: OplUpdateStatus) => {
      const installed = await installation()
      const file = join(installed.suiteRoot, 'update-status.json')
      await writeFileAtomic(file, JSON.stringify(status) + '\n', { mode: 0o600 })
    },
    discover: async (current, signal) => {
      const installed = await installation()
      return (await (await updater(installed)).checkRelease(current, { signal })).release
    },
    pending: async () => {
      const installed = await actualInstallation()
      const pending = await (
        await updater(installed)
      ).readPreparedUpdate(installed.suiteRoot, installed.officialVersion)
      if (!pending) armed = undefined
      return pending?.version ?? null
    },
    preparedUpdateNeedsReplacement: async () => {
      const installed = await installation()
      return (await updater(installed)).preparedUpdateNeedsReplacement(installed.suiteRoot)
    },
    armPending: async () => {
      const installed = await actualInstallation()
      const pending = await (
        await updater(installed)
      ).readPreparedUpdate(installed.suiteRoot, installed.officialVersion)
      if (!pending) return
      const identity = `${pending.version}:${pending.preparedAt}`
      if (armed === identity) return
      const watcher = (await import(
        pathToFileURL(join(installed.release, 'post-exit-update.mjs')).href
      )) as {
        armPostExitUpdate(input: object): Promise<boolean>
      }
      if (
        await watcher.armPostExitUpdate({
          root: installed.suiteRoot,
          application: installed.app,
          profileHome: installed.profileHome,
          skillDir: installed.skillDir,
          hostPid: process.pid,
          desktopPid: process.ppid,
        })
      )
        armed = identity
    },
    prepare: async (signal, expectedVersion) => {
      const installed = await installation()
      await (
        await updater(installed)
      ).prepareUpdate(installed.suiteRoot, installed.app, { signal, expectedVersion })
    },
    cancel: async () => {
      const installed = await installation()
      await (await updater(installed)).cancelPreparedUpdate(installed.suiteRoot)
    },
  }
}

/** Prefer the official registry owner only for profiles saved from npm. */
export function updateOperations(ctx: Context): UpdateOperations {
  const suite = suiteUpdateOperations(ctx)
  let selected: UpdateOperations | undefined
  const choose = async (): Promise<UpdateOperations> => {
    if (selected) return selected
    const manager = (ctx as Context & { get?: (name: string) => unknown }).get?.(
      'pluginManager',
    ) as Parameters<typeof createRegistryUpdater>[0] | undefined
    if (manager) {
      try {
        if ((await manager.listBundles()).some(registryBundleEnabled)) {
          const registry = createRegistryUpdater(manager)
          selected = {
            ...suite,
            ...registry,
            armPending: async () => {},
            preparedUpdateNeedsReplacement: async () => false,
            handoff: async () => {
              throw Error('插件已就绪，请重启官方桌面后生效')
            },
          }
        }
      } catch {
        // A missing or unavailable official manager leaves the legacy Suite path active.
      }
    }
    selected ??= suite
    return selected
  }
  return {
    installed: async () => (await choose()).installed(),
    automatic: suite.automatic,
    saveAutomatic: suite.saveAutomatic,
    policy: () => suite.policy?.() ?? { ...defaultUpdatePolicy },
    savePolicy: async (policy) => {
      const operations = await choose()
      if (!operations.savePolicy) throw new Error('Update settings are unavailable')
      await operations.savePolicy(policy)
    },
    load: async () => (await choose()).load(),
    save: async (status) => (await choose()).save(status),
    discover: async (current, signal) => (await choose()).discover(current, signal),
    pending: async () => (await choose()).pending(),
    preparedUpdateNeedsReplacement: async () =>
      (await choose()).preparedUpdateNeedsReplacement?.() ?? false,
    armPending: async () => (await choose()).armPending?.(),
    prepare: async (signal, expectedVersion) => (await choose()).prepare(signal, expectedVersion),
    cancel: async () => (await choose()).cancel(),
    inspect: async () => (await choose()).inspect?.() ?? 'desktop-unavailable',
    handoff: async () => (await choose()).handoff?.(),
  }
}
