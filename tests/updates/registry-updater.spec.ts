import { describe, expect, it, vi } from 'vitest'
import {
  createRegistryUpdater,
  type RegistryManager,
} from '../../src/updates/host/registry-updater.ts'

describe('registry updater', () => {
  it('lists only newer non-deprecated stable versions and marks the source', async () => {
    const manager = {
      listBundles: vi.fn(async () => [
        { name: '@one-person-lab/dsh-opl', version: '0.2.94', update: 'registry' },
      ]),
      listVersions: vi.fn(async () => ({
        status: 'listed' as const,
        registry: 'https://registry.npmjs.org',
        versions: [
          {
            version: '0.2.96',
            publishedAt: '2026-01-02T00:00:00.000Z',
            prerelease: false,
            bundle: true,
          },
          { version: '0.2.95', prerelease: false, bundle: true, deprecated: 'withdrawn' },
          { version: '0.2.95-main.1', prerelease: true },
        ],
      })),
      updateBundle: vi.fn(async () => ({ step: 'install', result: { application: 'applied' } })),
    }
    const updater = createRegistryUpdater(
      manager as unknown as RegistryManager,
      () => '0.2.3-alpha.3',
    )
    expect((await updater.installed()).source).toBe('registry')
    const release = await updater.discover(await updater.installed(), new AbortController().signal)
    expect(release).toMatchObject({ version: '0.2.96', compatibility: 'enhancement' })
    await updater.prepare(new AbortController().signal, '0.2.96')
    expect(manager.updateBundle).toHaveBeenCalledWith('@one-person-lab/dsh-opl', '0.2.96', {
      registry: 'https://registry.npmjs.org',
    })
    expect(await updater.pending()).toBe(null)
  })

  it('blocks an incompatible version as a full Suite update', async () => {
    const manager = {
      listBundles: vi.fn(async () => [
        { name: '@one-person-lab/dsh-opl', version: '0.2.94', update: 'registry' },
      ]),
      listVersions: vi.fn(async () => ({
        status: 'listed' as const,
        registry: null,
        versions: [
          {
            version: '0.2.95',
            prerelease: false,
            bundle: true,
            incompatible: { requirements: { 'engines.dsh': '>=0.2.4' } },
          },
        ],
      })),
      updateBundle: vi.fn(),
    }
    const updater = createRegistryUpdater(
      manager as unknown as RegistryManager,
      () => '0.2.3-alpha.3',
    )
    const release = await updater.discover(await updater.installed(), new AbortController().signal)
    expect(release).toMatchObject({ version: '0.2.95', compatibility: 'full-suite' })
    await expect(updater.prepare(new AbortController().signal, '0.2.95')).rejects.toThrow(/不兼容/)
    expect(manager.updateBundle).not.toHaveBeenCalled()
  })

  it('maps refused registry failures and keeps restart-required pending state', async () => {
    const manager = {
      listBundles: vi.fn(async () => [
        { name: '@one-person-lab/dsh-opl', version: '0.2.94', update: 'registry' },
      ]),
      listVersions: vi.fn(async () => ({
        status: 'refused' as const,
        problem: 'network',
        reason: 'offline',
      })),
      updateBundle: vi.fn(),
    }
    const updater = createRegistryUpdater(
      manager as unknown as RegistryManager,
      () => '0.2.3-alpha.3',
    )
    await expect(
      updater.discover(await updater.installed(), new AbortController().signal),
    ).rejects.toThrow(/registry 查询失败/)

    const restartManager = {
      ...manager,
      listVersions: vi.fn(async () => ({
        status: 'listed' as const,
        registry: null,
        versions: [{ version: '0.2.95', prerelease: false, bundle: true }],
      })),
      updateBundle: vi.fn(async () => ({
        step: 'install',
        result: { application: 'restart-required' },
      })),
    }
    const restartUpdater = createRegistryUpdater(
      restartManager as unknown as RegistryManager,
      () => '0.2.3-alpha.3',
    )
    await restartUpdater.discover(await restartUpdater.installed(), new AbortController().signal)
    await restartUpdater.prepare(new AbortController().signal, '0.2.95')
    expect(await restartUpdater.pending()).toBe('0.2.95')
  })
})
