import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listDesktopSessions } from '../../src/execution/host/desktop-sessions.ts'
import { harnessTransparencyMetadata } from '../../src/execution/host/harness-registry.ts'
import { safeFailureDetails } from '../../src/execution/host/adapters/failure-diagnostics.ts'

describe('WP3 desktop session discovery & WP4 transparency metadata', () => {
  it('lists Codex desktop sessions via official thread/list and filters by cwd', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'opl-dsh-desktop-sessions-'))
    const targetCwd = join(dir, 'project-a')
    const otherCwd = join(dir, 'project-b')
    await mkdir(targetCwd, { recursive: true })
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
    try {
      const result = await listDesktopSessions('codex', targetCwd, { command: fakeCodex })
      expect(result.supported).toBe(true)
      expect(result.harnessId).toBe('codex')
      expect(result.sessions).toHaveLength(2)
      expect(result.sessions[0]).toMatchObject({
        sessionId: 't-1',
        title: 'Refactor adapters',
        updatedAt: '2026-12-01T10:00:00.000Z',
      })
      expect(result.sessions[0]?.active).toBeUndefined()
      expect(result.sessions[1]).toMatchObject({
        sessionId: 't-2',
        title: 'Active desktop turn',
        active: true,
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('honestly reports unsupported discovery for Claude and Antigravity without disk scraping', async () => {
    const claude = await listDesktopSessions('claude', '/tmp')
    expect(claude.supported).toBe(false)
    expect(claude.sessions).toEqual([])
    expect(claude.unsupportedReason).toBeTruthy()

    const agy = await listDesktopSessions('antigravity', '/tmp')
    expect(agy.supported).toBe(false)
    expect(agy.sessions).toEqual([])
    expect(agy.unsupportedReason).toBeTruthy()
  })

  it('projects activeWriterConflict as a structured fail-closed failure label', () => {
    expect(safeFailureDetails({ type: 'activeWriterConflict' })).toEqual({
      errorName: 'activeWriterConflict',
    })
  })

  it('produces read-only configSource and capabilityNotes for Antigravity, Codex, and Claude', () => {
    const agyMac = harnessTransparencyMetadata('antigravity', 'darwin', {})
    expect(agyMac.configSource).toContain('~/.gemini')
    expect(agyMac.capabilityNotes).toContain('Antigravity')

    const agyCustom = harnessTransparencyMetadata('antigravity', 'darwin', {
      GEMINI_CLI_HOME: '/custom/gemini',
    })
    expect(agyCustom.configSource).toContain('/custom/gemini')

    const agyWin = harnessTransparencyMetadata('antigravity', 'win32', {})
    expect(agyWin.configSource).toContain('Git Bash')

    const codex = harnessTransparencyMetadata('codex', 'darwin', { CODEX_HOME: '/custom/codex' })
    expect(codex.configSource).toContain('/custom/codex')
    expect(codex.capabilityNotes).toContain('thread/list')

    const claude = harnessTransparencyMetadata('claude', 'darwin', {})
    expect(claude.configSource).toContain('~/.claude')
    expect(claude.capabilityNotes).toContain('OPL Gateway')
  })
})
