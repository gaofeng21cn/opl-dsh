import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BUILTIN_HARNESS_IDS,
  isPrimaryHarness,
  PRIMARY_HARNESS_IDS,
} from '../../src/execution/contracts/harness-groups.ts'
import { OFFICIAL_HARNESSES } from '../../src/execution/contracts/official-harnesses.ts'
import {
  adapterFor,
  automaticHarness,
  builtinHarnessPlugins,
  harnessAdapters,
} from '../../src/execution/host/adapters/index.ts'
import { defaultExecutionCatalog } from '../../src/execution/host/catalog.ts'
import { inspectHarness } from '../../src/execution/host/harness-registry.ts'
import { HarnessService } from '../../src/execution/host/harness.ts'
import type { HarnessPluginRegistration } from '../../src/execution/host/harness-plugin.ts'

const tempDirs: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('HarnessPluginRegistry', () => {
  it('retains exact 1:1 parity across all 12 built-in engines and group contracts', () => {
    const builtinIds = builtinHarnessPlugins.builtinIds()
    const expectedIds = [
      'dsh',
      'codex',
      'claude',
      'grok-build',
      'antigravity',
      'opencode',
      'minimax-code',
      'kimi-code',
      'qwen-code',
      'pi',
      'kilo',
      'vibe',
    ]
    expect(builtinIds).toEqual(expectedIds)
    expect(new Set(builtinIds)).toEqual(new Set(BUILTIN_HARNESS_IDS))
    expect([...PRIMARY_HARNESS_IDS].every((id) => isPrimaryHarness(id))).toBe(true)
    expect(
      builtinIds.every((id) => PRIMARY_HARNESS_IDS.includes(id as any) || !isPrimaryHarness(id)),
    ).toBe(true)
    for (const entry of OFFICIAL_HARNESSES) {
      expect(builtinIds).toContain(entry.id)
    }
    expect(harnessAdapters.map((adapter) => adapter.id)).toEqual(builtinIds)
    expect(defaultExecutionCatalog().harnesses.map((item) => item.id)).toEqual(builtinIds)
  })

  it('registers external CLI Harness plugins across catalog, routing, discovery, and disposer cleanup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'opl-harness-plugin-'))
    tempDirs.push(root)
    const binDir = join(root, 'plugin-bin')
    await mkdir(binDir, { recursive: true })
    const cmdName = process.platform === 'win32' ? 'acme-cli.cmd' : 'acme-cli'
    const cmdPath = join(binDir, cmdName)
    await writeFile(
      cmdPath,
      process.platform === 'win32'
        ? '@echo off\r\necho acme-cli 0.4.2\r\n'
        : '#!/bin/sh\necho acme-cli 0.4.2\n',
    )
    if (process.platform !== 'win32') await chmod(cmdPath, 0o700)

    const plugin: HarnessPluginRegistration = {
      id: 'acme-cli',
      definition: {
        id: 'acme-cli',
        name: 'Acme CLI',
        kind: 'acp',
        command: 'acme-cli',
        adapter: 'acp-v1',
      },
      adapter: {
        id: 'acme-cli',
        transport: 'acp',
        capabilities: {
          transport: 'acp',
          authentication: 'official-account',
          protocols: [],
          customEndpoint: false,
          permissions: ['workspace', 'full-access'],
          sessionLoad: true,
          cancel: true,
          reasoning: 'cli-advertised',
          autoReview: 'unsupported',
        },
        matches: (ref) => ref.provider === 'acme-provider',
        available: async () => ({ available: true }),
      },
      installation: {
        command: 'acme-cli',
        website: 'https://example.com/acme-cli',
        instructions: 'External test CLI harness plugin.',
      },
      knownRoots: () => [binDir],
      automaticRoute: {
        priority: 100,
        matches: (ref) => ref.provider === 'acme-provider',
      },
    }

    const fakeCtx = {
      on: () => {},
      effect: () => () => {},
      sessions: { list: () => [] },
      logger: { warn: () => {}, info: () => {}, error: () => {} },
    } as never
    const service = new HarnessService(fakeCtx, { home: root })
    const disposer = service.registerHarnessPlugin(plugin)

    try {
      expect(
        defaultExecutionCatalog()
          .harnesses.map((entry) => entry.id)
          .includes('acme-cli'),
      ).toBe(true)
      expect(adapterFor('acme-cli', { provider: 'acme-provider', model: 'acme-1' })?.id).toBe(
        'acme-cli',
      )
      expect(automaticHarness({ provider: 'acme-provider', model: 'acme-1' })).toBe('acme-cli')

      vi.stubEnv('PATH', root)
      const inspected = await inspectHarness(plugin.definition, root)
      expect(inspected).toMatchObject({
        id: 'acme-cli',
        installed: true,
        runnable: true,
        verification: 'verified',
        version: 'acme-cli 0.4.2',
        path: cmdPath,
      })

      const installs = await service.installations()
      expect(installs.some((entry) => entry.id === 'acme-cli' && entry.installed)).toBe(true)
    } finally {
      disposer()
      await service.dispose()
    }

    expect(builtinHarnessPlugins.isRegistered('acme-cli')).toBe(false)
    expect(
      defaultExecutionCatalog()
        .harnesses.map((entry) => entry.id)
        .includes('acme-cli'),
    ).toBe(false)
    expect(automaticHarness({ provider: 'acme-provider', model: 'acme-1' })).toBeUndefined()
  })
})
