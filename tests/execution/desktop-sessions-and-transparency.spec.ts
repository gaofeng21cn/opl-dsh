import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listDesktopSessions } from '../../src/execution/host/desktop-sessions.ts'
import { harnessTransparencyMetadata } from '../../src/execution/host/harness-registry.ts'
import { safeFailureDetails } from '../../src/execution/host/adapters/failure-diagnostics.ts'
import { HarnessService } from '../../src/execution/host/harness.ts'
import { ExecutionCatalogStore } from '../../src/execution/host/catalog.ts'
import { adapterFor } from '../../src/execution/host/adapters/index.ts'
import { testPeerConnection } from '../test-peer.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
})

async function createFakeCodex(dir: string, targetCwd: string, otherCwd: string) {
  const fakeCodex = join(dir, 'fake-codex.mjs')
  await writeFile(
    fakeCodex,
    `#!${process.execPath}
import readline from 'node:readline'
const rl = readline.createInterface({ input: process.stdin })
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { serverInfo: { name: 'mock-codex' } } })
  } else if (msg.method === 'thread/list') {
    send({
      id: msg.id,
      result: {
        data: [
          { id: 't-1', name: 'Refactor adapters', cwd: ${JSON.stringify(targetCwd)}, updatedAt: ${Date.parse('2026-12-01T10:00:00Z') / 1000}, status: { type: 'idle' } },
          { id: 't-2', name: 'Active desktop turn', cwd: ${JSON.stringify(targetCwd)}, updatedAt: ${Date.parse('2026-12-01T11:00:00Z') / 1000}, status: { type: 'active', activeFlags: [] } },
          { id: 't-3', title: 'Other workspace', cwd: ${JSON.stringify(otherCwd)}, updatedAt: '2026-12-01T12:00:00Z' },
        ],
      },
    })
  }
})
`,
    'utf8',
  )
  await chmod(fakeCodex, 0o755)
  return fakeCodex
}

function setupHarnessContext(
  cwd: string,
  opts: {
    sessionId?: string
    hasTurns?: boolean
    running?: boolean
  } = {},
) {
  const sessionId = opts.sessionId ?? 'dsh-s-1'
  const session = {
    id: sessionId,
    header: { cwd },
    snapshotEvents: () => (opts.hasTurns ? [{ type: 'turn/start', data: {} }] : []),
  }
  const ctx = {
    connection: testPeerConnection,
    get: () => undefined,
    agents: {
      get: (id: string) =>
        id === sessionId && opts.running ? { id, status: 'running' } : undefined,
      list: () => [],
    },
    sessions: {
      get: (id: string) => (id === sessionId ? session : undefined),
      list: () => [session],
    },
    permissionPresets: {
      current: () => 'workspace',
    },
    sessionProjections: {
      snapshot: () => ({
        values: {
          workingDirectory: cwd,
          modelSelection: {
            lastUsed: null,
            next: { provider: 'opl-gateway', model: 'codex::gpt-5.4' },
          },
        },
      }),
    },
    waterfall: async (_event: string, _request: unknown, next: () => Promise<unknown>) => next(),
    llm: {
      listProviders: () => [{ id: 'opl-gateway', name: 'OPL Gateway' }],
      listConfigurableProviders: () => [],
      listModels: async () => [
        { id: 'codex::gpt-5.4', name: 'GPT-5.4' },
        { id: 'aws::claude-sonnet-current', name: 'Claude Sonnet' },
      ],
      resolveModelInfo: async (provider: string, id: string) => ({ id, name: id, provider }),
    },
    credentials: {
      resolve: async () => ({ value: 'test-gateway-key' }),
    },
    typertGateway: {
      invoke: async ({ method }: { method: string }) => {
        if (method === 'modelCatalog') {
          return {
            default: { provider: 'opl-gateway', model: 'codex::gpt-5.4' },
            groups: [
              {
                id: 'opl-gateway',
                name: 'OPL Gateway',
                models: [
                  { id: 'codex::gpt-5.4', name: 'GPT-5.4' },
                  { id: 'aws::claude-sonnet-current', name: 'Claude Sonnet' },
                ],
              },
            ],
          }
        }
        return null
      },
    },
  } as unknown as Context
  return { ctx, sessionId }
}

describe('WP3 desktop session discovery & WP4 transparency metadata', () => {
  it('lists Codex desktop sessions via official thread/list, sorts newest first, and filters by cwd', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'opl-dsh-desktop-sessions-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const targetCwd = await realpath(
      await mkdir(join(dir, 'project-a'), { recursive: true }).then(() => join(dir, 'project-a')),
    )
    const otherCwd = join(dir, 'project-b')
    const fakeCodex = await createFakeCodex(dir, targetCwd, otherCwd)
    const result = await listDesktopSessions('codex', targetCwd, { command: fakeCodex })
    expect(result.supported).toBe(true)
    expect(result.harnessId).toBe('codex')
    expect(result.sessions).toHaveLength(2)
    expect(result.sessions[0]).toMatchObject({
      sessionId: 't-2',
      title: 'Active desktop turn',
      active: true,
    })
    expect(result.sessions[1]).toMatchObject({
      sessionId: 't-1',
      title: 'Refactor adapters',
      updatedAt: '2026-12-01T10:00:00.000Z',
    })
    expect(result.sessions[1]?.active).toBeUndefined()
  })

  it('lists Claude desktop sessions via official listSessions, filtering archived and foreign cwds', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'opl-claude-sessions-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const targetCwd = await realpath(
      await mkdir(join(dir, 'proj'), { recursive: true }).then(() => join(dir, 'proj')),
    )
    const otherCwd = join(dir, 'other')
    const listClaudeSessions = vi.fn(async () => [
      {
        sessionId: 'c-old',
        summary: 'First summary',
        lastModified: Date.parse('2026-12-01T09:00:00Z'),
        cwd: targetCwd,
      },
      {
        sessionId: 'c-new',
        customTitle: 'Renamed title',
        summary: 'Ignored summary',
        lastModified: Date.parse('2026-12-01T12:00:00Z'),
        cwd: targetCwd,
      },
      {
        sessionId: 'c-archived',
        summary: 'Archived',
        lastModified: Date.parse('2026-12-01T13:00:00Z'),
        cwd: targetCwd,
        archived: true,
      },
      {
        sessionId: 'c-other',
        summary: 'Other project',
        lastModified: Date.parse('2026-12-01T14:00:00Z'),
        cwd: otherCwd,
      },
    ])
    const result = await listDesktopSessions('claude', targetCwd, { listClaudeSessions })
    expect(listClaudeSessions).toHaveBeenCalledWith({
      dir: targetCwd,
      limit: 20,
      includeWorktrees: false,
    })
    expect(result.supported).toBe(true)
    expect(result.sessions).toEqual([
      {
        sessionId: 'c-new',
        title: 'Renamed title',
        cwd: targetCwd,
        updatedAt: '2026-12-01T12:00:00.000Z',
      },
      {
        sessionId: 'c-old',
        title: 'First summary',
        cwd: targetCwd,
        updatedAt: '2026-12-01T09:00:00.000Z',
      },
    ])

    const failed = await listDesktopSessions('claude', targetCwd, {
      listClaudeSessions: async () => {
        throw Error('sdk unavailable')
      },
    })
    expect(failed.supported).toBe(false)
    expect(failed.sessions).toEqual([])
    expect(failed.unsupportedReason).toContain('Claude Agent SDK')
  })

  it('honestly reports unsupported discovery for Antigravity without disk scraping', async () => {
    const agy = await listDesktopSessions('antigravity', '/tmp')
    expect(agy.supported).toBe(false)
    expect(agy.sessions).toEqual([])
    expect(agy.unsupportedReason).toContain('agy acp')
  })

  it('wires configured command, bind validation, and activeWriterConflict rollback in HarnessService', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'opl-bind-desktop-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const home = join(dir, 'home')
    const cwd = await realpath(
      await mkdir(join(dir, 'workspace'), { recursive: true }).then(() => join(dir, 'workspace')),
    )
    const fakeCodex = await createFakeCodex(dir, cwd, join(dir, 'elsewhere'))

    // Fake ACP bridge that accepts t-1 and rejects t-active with activeWriterConflict.
    const fakeBridge = join(dir, 'fake-bridge.mjs')
    await writeFile(
      fakeBridge,
      `#!${process.execPath}
import readline from 'node:readline'
const rl = readline.createInterface({ input: process.stdin })
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n')
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'codex', version: 'native' } } })
  } else if (msg.method === 'session/load') {
    if (msg.params?.sessionId === 't-active') {
      send({ id: msg.id, error: { code: 'HARNESS_EXECUTION', data: { service: 'codex', errorName: 'activeWriterConflict' } } })
    } else {
      send({ id: msg.id, result: { sessionId: msg.params.sessionId, models: { currentModelId: 'gpt-5.4' } } })
    }
  }
})
`,
      'utf8',
    )
    await chmod(fakeBridge, 0o755)

    const catalogStore = new ExecutionCatalogStore(home)
    await catalogStore.update((current) => ({
      catalog: {
        ...current,
        harnesses: current.harnesses.map((item) =>
          item.id === 'codex' ? { ...item, command: fakeCodex } : item,
        ),
      },
      result: undefined,
    }))
    await catalogStore.dispose()

    const codexAdapter = adapterFor('codex', { provider: 'opl-gateway', model: 'codex::gpt-5.4' })!
    vi.spyOn(codexAdapter, 'available').mockResolvedValue({ available: true })
    vi.spyOn(codexAdapter, 'prepare').mockResolvedValue({
      home,
      command: process.execPath,
      args: [fakeBridge],
      env: process.env,
    })

    const { ctx, sessionId } = setupHarnessContext(cwd)
    const service = new HarnessService(ctx, { home, resolveKey: async () => 'test-key' })
    cleanups.push(() => service.dispose())

    const listed = await service.desktopSessions({ harnessId: 'codex', sessionId })
    expect(listed.supported).toBe(true)
    expect(listed.canBind).toBe(true)
    expect(listed.sessions).toHaveLength(2)

    // Active writer conflict must fail closed without leaving a bound record.
    await expect(
      service.bindDesktopSession({
        sessionId,
        harnessId: 'codex',
        externalSessionId: 't-active',
        title: 'Active desktop turn',
      }),
    ).rejects.toThrow('目标桌面会话正在另一端活跃执行')
    expect(
      (await service.desktopSessions({ harnessId: 'codex', sessionId })).boundSessionId,
    ).toBeUndefined()

    // Idle thread binds cleanly and becomes reported as boundSessionId.
    const bound = await service.bindDesktopSession({
      sessionId,
      harnessId: 'codex',
      externalSessionId: 't-1',
      title: 'Refactor adapters',
    })
    expect(bound).toMatchObject({
      sessionId,
      harnessId: 'codex',
      externalSessionId: 't-1',
      title: 'Refactor adapters',
    })
    const after = await service.desktopSessions({ harnessId: 'codex', sessionId })
    expect(after.boundSessionId).toBe('t-1')

    // Missing Claude desktop session fails closed before any connection/selection changes.
    const { ctx: claudeCtx, sessionId: claudeId } = setupHarnessContext(cwd, {
      sessionId: 'dsh-claude-1',
    })
    Object.assign(claudeCtx.sessionProjections, {
      snapshot: () => ({
        values: {
          workingDirectory: cwd,
          modelSelection: {
            lastUsed: null,
            next: { provider: 'opl-gateway', model: 'aws::claude-sonnet-current' },
          },
        },
      }),
    })
    const claudeAdapter = adapterFor('claude', {
      provider: 'opl-gateway',
      model: 'aws::claude-sonnet-current',
    })!
    vi.spyOn(claudeAdapter, 'available').mockResolvedValue({ available: true })
    const getClaudeSessionInfo = vi.fn(async () => undefined)
    const claudeService = new HarnessService(claudeCtx, {
      home: join(dir, 'home-claude'),
      resolveKey: async () => 'test-key',
      desktopSessions: { getClaudeSessionInfo },
    })
    cleanups.push(() => claudeService.dispose())
    await expect(
      claudeService.bindDesktopSession({
        sessionId: claudeId,
        harnessId: 'claude',
        externalSessionId: 'c-missing',
      }),
    ).rejects.toThrow('未在当前项目目录中找到指定的 Claude 桌面会话')
    expect(getClaudeSessionInfo).toHaveBeenCalledWith('c-missing', { dir: cwd })

    // Non-blank DSH conversation refuses desktop binding.
    const { ctx: dirtyCtx, sessionId: dirtyId } = setupHarnessContext(cwd, {
      sessionId: 'dsh-dirty',
      hasTurns: true,
    })
    const dirtyService = new HarnessService(dirtyCtx, { home: join(dir, 'home-dirty') })
    cleanups.push(() => dirtyService.dispose())
    const dirtyListed = await dirtyService.desktopSessions({
      harnessId: 'claude',
      sessionId: dirtyId,
    })
    expect(dirtyListed.canBind).toBe(false)
    expect(dirtyListed.cannotBindReason).toContain('新建空白对话')
    await expect(
      dirtyService.bindDesktopSession({
        sessionId: dirtyId,
        harnessId: 'claude',
        externalSessionId: 'c-1',
      }),
    ).rejects.toThrow('新建空白对话')
  })

  it('projects activeWriterConflict as a structured fail-closed failure label', () => {
    expect(safeFailureDetails({ type: 'activeWriterConflict' })).toEqual({
      errorName: 'activeWriterConflict',
    })
  })

  it('produces read-only configSource, capabilityNotes, and structured workflowInheritance', () => {
    const agyMac = harnessTransparencyMetadata('antigravity', 'darwin', {})
    expect(agyMac.configSource).toContain('~/.gemini/config/')
    expect(agyMac.capabilityNotes).toContain('Antigravity')
    expect(agyMac.workflowInheritance).toEqual({
      kind: 'antigravity-posix',
      configPath: '~/.gemini',
    })

    const agyCustom = harnessTransparencyMetadata('antigravity', 'darwin', {
      GEMINI_CLI_HOME: '/custom/gemini',
    })
    expect(agyCustom.configSource).toContain('/custom/gemini')
    expect(agyCustom.workflowInheritance).toEqual({
      kind: 'antigravity-posix',
      configPath: '/custom/gemini',
    })

    const agyWin = harnessTransparencyMetadata('antigravity', 'win32', {})
    expect(agyWin.configSource).toContain('Git Bash')
    expect(agyWin.workflowInheritance).toEqual({ kind: 'antigravity-win32' })

    const codex = harnessTransparencyMetadata('codex', 'darwin', { CODEX_HOME: '/custom/codex' })
    expect(codex.configSource).toContain('/custom/codex')
    expect(codex.capabilityNotes).toContain('thread/list')
    expect(codex.workflowInheritance).toEqual({ kind: 'codex', configPath: '/custom/codex' })

    const claude = harnessTransparencyMetadata('claude', 'darwin', {})
    expect(claude.configSource).toContain('~/.claude')
    expect(claude.capabilityNotes).toContain('OPL Gateway')
    expect(claude.capabilityNotes).toContain('listSessions')
    expect(claude.workflowInheritance).toEqual({ kind: 'claude', configPath: '~/.claude' })
  })
})
