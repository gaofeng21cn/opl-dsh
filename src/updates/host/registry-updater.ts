import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
import type { BundleInfo, PluginManager } from '@deepseek-ai/dsh-plugin-manager'
import { updateFailureError } from '../../../installer/update-errors.mjs'
import { mkdir, readFile } from 'node:fs/promises'
import writeFileAtomic from 'write-file-atomic'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { join } from 'node:path'
import { gt, minVersion, rcompare } from 'semver'
import type { OplUpdateRelease } from '../contracts.ts'
import type { InstalledUpdateIdentity, UpdateOperations } from './controller.ts'

const packageName = '@one-person-lab/dsh-opl'
export type RegistryManager = Pick<PluginManager, 'listBundles' | 'listVersions' | 'updateBundle'>
declare const __OPL_SUITE_VERSION__: string
type RegistryOperations = Pick<
  UpdateOperations,
  'installed' | 'load' | 'save' | 'discover' | 'pending' | 'prepare' | 'cancel' | 'inspect'
>

function statusFile(): string {
  return join(dshHomePath(), 'opl-dsh/update-status.json')
}

export function createRegistryUpdater(
  pluginManager: RegistryManager,
  readOfficialVersion = getDshRuntimeVersion,
): RegistryOperations {
  let target:
    | { version: string; registry?: string | null; compatibility: 'enhancement' | 'full-suite' }
    | undefined
  let pendingVersion: string | null = null
  const current = async (): Promise<InstalledUpdateIdentity> => {
    const bundle = (await pluginManager.listBundles()).find((item) => item.name === packageName)
    if (!bundle) throw new Error('当前 profile 未安装 OPL DSH 插件')
    return {
      suiteVersion:
        bundle.version ??
        (typeof __OPL_SUITE_VERSION__ === 'string' ? __OPL_SUITE_VERSION__ : '0.0.0'),
      officialVersion: readOfficialVersion(),
      localCandidate: false,
      source: 'registry',
    }
  }
  return {
    installed: current,
    load: async () => {
      try {
        return JSON.parse(await readFile(statusFile(), 'utf8'))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError)
          return null
        throw error
      }
    },
    save: async (status) => {
      await mkdir(join(dshHomePath(), 'opl-dsh'), { recursive: true, mode: 0o700 })
      await writeFileAtomic(statusFile(), JSON.stringify(status) + '\n', { mode: 0o600 })
    },
    discover: async (installed, signal): Promise<OplUpdateRelease | null> => {
      const answer = await pluginManager.listVersions(packageName, undefined, signal)
      if (answer.status === 'refused') {
        if (answer.problem === 'not-updatable') {
          target = undefined
          return null
        }
        throw updateFailureError(
          new Error(`npm registry 查询失败（${answer.problem}）`),
          'discovery',
          answer.problem === 'network'
            ? 'network'
            : answer.problem === 'not-found'
              ? 'http'
              : 'unknown',
        )
      }
      const versions = answer.versions
        .filter(
          (version) =>
            version.bundle &&
            !version.deprecated &&
            !version.prerelease &&
            gt(version.version, installed.suiteVersion),
        )
        .sort((left, right) => rcompare(left.version, right.version))
      const latest = versions[0]
      if (!latest) {
        target = undefined
        return null
      }
      const requirement =
        latest.incompatible?.requirements?.['engines.dsh'] ??
        (latest.incompatible?.requirements
          ? Object.values(latest.incompatible.requirements)[0]
          : undefined)
      const compatibility = latest.incompatible ? 'full-suite' : 'enhancement'
      target = {
        version: latest.version,
        ...(answer.registry === undefined ? {} : { registry: answer.registry }),
        compatibility,
      }
      return {
        version: latest.version,
        officialVersion: requirement
          ? (minVersion(requirement)?.version ?? requirement)
          : installed.officialVersion,
        url: `https://www.npmjs.com/package/${packageName}/v/${latest.version}`,
        publishedAt: latest.publishedAt ?? new Date().toISOString(),
        compatibility,
        ...(requirement
          ? { summary: `需先升级官方桌面至 ${requirement.replace(/^>=\s*/u, '')}` }
          : {}),
      }
    },
    pending: async () => pendingVersion,
    prepare: async (signal, expectedVersion) => {
      if (signal.aborted) throw signal.reason ?? new Error('更新已取消')
      if (!target || target.version !== expectedVersion || target.compatibility !== 'enhancement')
        throw new Error('目标插件版本不兼容或已过期')
      const result = await pluginManager.updateBundle(
        packageName,
        expectedVersion,
        target.registry === undefined ? undefined : { registry: target.registry },
      )
      const { application, error, packageResult } = result.result
      if (
        result.step !== 'install' ||
        error ||
        (application !== 'applied' && application !== 'restart-required')
      ) {
        const kind = packageResult?.kind
        const reason =
          kind === 'network' || kind === 'timeout' || kind === 'integrity'
            ? kind
            : kind === 'not-found' || kind === 'no-matching-version'
              ? 'http'
              : error?.code === 'incompatible-version'
                ? 'installation'
                : error?.code === 'stop-profile'
                  ? 'busy'
                  : 'installation'
        throw updateFailureError(
          new Error(`官方插件升级失败（${result.step}/${error?.code ?? application}）`),
          'apply',
          reason,
        )
      }
      pendingVersion = application === 'restart-required' ? expectedVersion : null
      return application
    },
    cancel: async () => {},
    inspect: async () => 'desktop-unavailable',
  }
}

export function registryBundleEnabled(bundle: Pick<BundleInfo, 'name' | 'update'>): boolean {
  return bundle.name === packageName && bundle.update === 'registry'
}
