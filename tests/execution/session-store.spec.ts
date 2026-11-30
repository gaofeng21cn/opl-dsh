import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { HarnessSessionStore } from '../../src/execution/host/session-store.ts'
import type { HarnessSession } from '../../src/execution/contracts/sessions.ts'
const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'opl-session-store-'))
  roots.push(root)
  const store = new HarnessSessionStore(root)
  await mkdir(join(root, 'profiles/desktop'), { recursive: true })
  return { root, store }
}
const record = (id: string): HarnessSession => ({
  id,
  combination: 'dsh/deepseek-flash',
  harnessRef: 'dsh',
  modelRef: { provider: 'opl-gateway', model: 'deepseek-flash' },
  cwd: '/tmp',
  acpSessionId: 'native-' + id,
  origin: { kind: 'desktop', sessionId: 'manual' },
  title: id,
  sandbox: 'read-only',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  turns: [],
})

describe('per-session durable storage', () => {
  it('restores frozen external review modes without rewriting legacy records', async () => {
    const { root, store } = await fixture()
    const old = record('legacy')
    const current = {
      ...record('auto'),
      harnessRef: 'zcode',
      zcodeMode: 'build' as const,
      externalAutoReview: true,
    }
    await store.saveChanged([old, current])
    const restored = await new HarnessSessionStore(root).load()
    expect(restored).toContainEqual(current)
    expect(restored.find((item) => item.id === 'legacy')).not.toHaveProperty('zcodeMode')
    await writeFile(store.filename('auto'), JSON.stringify({ ...current, zcodeMode: 'auto' }))
    await expect(new HarnessSessionStore(root).load()).rejects.toThrow()
    await writeFile(
      store.filename('auto'),
      JSON.stringify({ ...current, externalAutoReview: 'yes' }),
    )
    await expect(new HarnessSessionStore(root).load()).rejects.toThrow()
  })

  it('preserves an opaque official conversation id across reloads and rejects empty references', async () => {
    const { root, store } = await fixture()
    const session = { ...record('ordinary'), nativeSessionId: 'native-session' }
    await store.saveChanged([session])
    expect(await new HarnessSessionStore(root).load()).toContainEqual(session)
    await writeFile(store.filename('ordinary'), JSON.stringify({ ...session, nativeSessionId: '' }))
    await expect(new HarnessSessionStore(root).load()).rejects.toThrow('官方对话引用')
  })
  it.each(['dsh', 'minimax-code', 'codex', 'claude', 'grok-build'])(
    'reloads authorized full-access %s sessions from both storage generations',
    async (harnessRef) => {
      const { root, store } = await fixture()
      const session = { ...record('full-access'), harnessRef, sandbox: 'full-access' as const }
      const bytes = JSON.stringify([session])
      await writeFile(store.legacyFilename, bytes)
      expect(await store.load()).toContainEqual(session)
      session.title = 'persisted update'
      await store.saveChanged([session])
      expect(await new HarnessSessionStore(root).load()).toContainEqual(session)
      expect(await readFile(store.legacyFilename, 'utf8')).toBe(bytes)
    },
  )

  it.each(['legacy journal', 'per-session files'] as const)(
    'loads historical full-access records alongside active sessions from %s without changing their data',
    async (generation) => {
      const { root, store } = await fixture()
      const sessions = ['step-code', 'mimo-code', 'zcode', 'pool', 'removed-custom-acp'].map(
        (harnessRef): HarnessSession & { extension: { retained: boolean } } => ({
          ...record(harnessRef),
          harnessRef,
          combination: `${harnessRef}/historical-model`,
          sandbox: 'full-access',
          extension: { retained: true },
          turns: [
            {
              operationId: `operation-${harnessRef}`,
              state: 'completed',
              prompt: 'saved prompt',
              text: 'saved response',
              fingerprint: 'saved-fingerprint',
              tools: [
                {
                  id: 'saved-tool',
                  title: 'Saved tool',
                  status: 'completed',
                  kind: 'read',
                  outputJson: '{"saved":true}',
                },
              ],
            },
          ],
        }),
      )
      const ordinary = { ...record('ordinary'), sandbox: 'full-access' as const }
      const expected = [...sessions, ordinary]
      const sourceBytes = new Map<string, string>()
      if (generation === 'legacy journal') {
        const bytes = JSON.stringify(expected, null, 2) + '\n'
        sourceBytes.set(store.legacyFilename, bytes)
        await writeFile(store.legacyFilename, bytes)
      } else {
        await mkdir(store.directory, { recursive: true })
        for (const session of expected) {
          const bytes = JSON.stringify(session, null, 2) + '\n'
          sourceBytes.set(store.filename(session.id), bytes)
          await writeFile(store.filename(session.id), bytes)
        }
      }
      const restored = await store.load()
      expect(restored).toHaveLength(expected.length)
      expect(restored).toEqual(expect.arrayContaining(expected))
      expect(await store.saveChanged(restored)).toEqual([])
      for (const [filename, bytes] of sourceBytes)
        expect(await readFile(filename, 'utf8')).toBe(bytes)

      const fresh = { ...record('new-session'), sandbox: 'workspace' as const }
      await store.saveChanged([...restored, fresh])
      const reloaded = await new HarnessSessionStore(root).load()
      expect(reloaded).toHaveLength(expected.length + 1)
      expect(reloaded).toEqual(expect.arrayContaining([...expected, fresh]))
      for (const [filename, bytes] of sourceBytes)
        expect(await readFile(filename, 'utf8')).toBe(bytes)
    },
  )

  it('preserves legacy bytes and unknown fields while migrating once', async () => {
    const { root, store } = await fixture()
    const legacy = [{ ...record('one'), futureExtension: { owner: 'retain-me' } }]
    const bytes = JSON.stringify(legacy, null, 2)
    await writeFile(store.legacyFilename, bytes)
    expect(await store.load()).toMatchObject(legacy)
    expect(await readFile(store.legacyFilename, 'utf8')).toBe(bytes)
    // A retained legacy file is not a second live owner after migration.
    await writeFile(store.legacyFilename, 'not a live database anymore')
    expect(await new HarnessSessionStore(root).load()).toMatchObject(legacy)
  })

  it('resumes an interrupted migration and preserves newer migrated records', async () => {
    const { root, store } = await fixture()
    await writeFile(store.legacyFilename, JSON.stringify([record('first'), record('second')]))
    await mkdir(store.directory, { recursive: true })
    await writeFile(
      store.filename('first'),
      JSON.stringify({ ...record('first'), title: 'newer committed title', future: true }),
    )
    const loaded = await store.load()
    expect(loaded).toMatchObject([
      { id: 'first', title: 'newer committed title', future: true },
      { id: 'second' },
    ])
    expect(await new HarnessSessionStore(root).load()).toEqual(expect.arrayContaining(loaded))
  })

  it('writes only changed sessions and snapshots concurrent writes at admission', async () => {
    const { root, store } = await fixture()
    await store.load()
    const one = record('one'),
      two = record('two')
    expect(await store.saveChanged([one, two])).toEqual(['one', 'two'])
    const untouched = await stat(store.filename('two'))
    one.title = 'first update'
    const first = store.saveChanged([one, two])
    one.title = 'second update'
    const second = store.saveChanged([one, two])
    expect(await first).toEqual(['one'])
    expect(await second).toEqual(['one'])
    expect(await store.saveChanged([one, two])).toEqual([])
    expect((await stat(store.filename('two'))).ino).toBe(untouched.ino)
    expect(await new HarnessSessionStore(root).load()).toContainEqual(one)
  })

  it.each(
    [
      { sandbox: 'unrestricted', harnessRef: 'step-code' },
      { harnessRef: '' },
      { createdAt: 'invalid timestamp' },
      { origin: { kind: 'unknown', sessionId: 'parent' } },
      { modelRef: { provider: 'opl-gateway' } },
      {
        turns: [
          { operationId: 'op', state: 'unknown', prompt: '', text: '', fingerprint: '', tools: [] },
        ],
      },
    ].flatMap((invalid) =>
      ['legacy journal', 'per-session files'].map((generation) => ({ generation, invalid })),
    ),
  )(
    'rejects structurally corrupted records and retains their source: %j',
    async ({ generation, invalid }) => {
      const { store } = await fixture()
      const session = { ...record('bad'), ...invalid }
      const filename =
        generation === 'legacy journal' ? store.legacyFilename : store.filename(session.id)
      await mkdir(store.directory, { recursive: true })
      const bytes = JSON.stringify(generation === 'legacy journal' ? [session] : session)
      await writeFile(filename, bytes)
      await expect(store.load()).rejects.toThrow('原文件已保留')
      expect(await readFile(filename, 'utf8')).toBe(bytes)
      await expect(
        readFile(join(store.directory, 'migration-complete.json')),
      ).rejects.toMatchObject({
        code: 'ENOENT',
      })
    },
  )

  it('refuses invalid persisted records without overwriting the source', async () => {
    const { store } = await fixture()
    const bytes = JSON.stringify([{ ...record('broken'), turns: { unexpected: true } }])
    await writeFile(store.legacyFilename, bytes)
    await expect(store.load()).rejects.toThrow('轮次损坏')
    expect(await readFile(store.legacyFilename, 'utf8')).toBe(bytes)
    await expect(readFile(join(store.directory, 'migration-complete.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })
})
