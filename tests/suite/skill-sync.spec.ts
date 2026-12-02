import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { syncCodexSkill } from '../../src/suite/skill-sync.ts'

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'opl-skill-sync-'))
  roots.push(root)
  const source = join(root, 'source')
  const target = join(root, 'codex/skills/opl-dsh-official')
  await mkdir(join(source, 'coordinator'), { recursive: true })
  await mkdir(join(target, 'coordinator'), { recursive: true })
  await writeFile(join(source, 'SKILL.md'), 'source skill\n')
  await writeFile(join(source, 'control.mjs'), 'source control\n')
  await writeFile(join(source, 'coordinator/runtime.mjs'), 'source runtime\n')
  await writeFile(join(target, 'SKILL.md'), 'source skill\n')
  await writeFile(join(target, 'control.mjs'), 'source control\n')
  await writeFile(join(target, 'coordinator/runtime.mjs'), 'source runtime\n')
  await writeFile(join(target, 'config.json'), '{"ledger":"/tmp/ledger","autoStart":false}\n')
  const managed = {
    'SKILL.md': digest('source skill\n'),
    'control.mjs': digest('source control\n'),
    'coordinator/runtime.mjs': digest('source runtime\n'),
    'config.json': digest('{"ledger":"/tmp/ledger","autoStart":false}\n'),
  }
  await writeFile(
    join(target, '.opl-install.json'),
    JSON.stringify({ owner: 'opl-dsh-suite', files: managed }) + '\n',
  )
  return { root, source, target }
}

describe('Codex Skill 自同步', () => {
  it('未安装时不写入目标目录', async () => {
    const root = await mkdtemp(join(tmpdir(), 'opl-skill-sync-empty-'))
    roots.push(root)
    const target = join(root, 'codex/skills/opl-dsh-official')
    expect(await syncCodexSkill({ targetRoot: target, sourceRoot: root })).toBe(false)
    await expect(stat(target)).rejects.toThrow()
  })

  it('完全一致时零改写并保留配置', async () => {
    const { source, target } = await fixture()
    const before = await readFile(join(target, '.opl-install.json'))
    expect(await syncCodexSkill({ targetRoot: target, sourceRoot: source })).toBe(false)
    expect(await readFile(join(target, '.opl-install.json'))).toEqual(before)
    expect(await readFile(join(target, 'config.json'), 'utf8')).toContain('autoStart":false')
  })

  it('源文件变化时原子同步并刷新清单', async () => {
    const { source, target } = await fixture()
    await writeFile(join(source, 'control.mjs'), 'updated control\n')
    expect(await syncCodexSkill({ targetRoot: target, sourceRoot: source })).toBe(true)
    expect(await readFile(join(target, 'control.mjs'), 'utf8')).toBe('updated control\n')
    expect(
      JSON.parse(await readFile(join(target, '.opl-install.json'), 'utf8')).files['control.mjs'],
    ).toBe(digest('updated control\n'))
  })

  it('拒绝手动修改和清单外文件', async () => {
    const first = await fixture()
    await writeFile(join(first.target, 'control.mjs'), 'manual\n')
    expect(await syncCodexSkill({ targetRoot: first.target, sourceRoot: first.source })).toBe(false)
    expect(await readFile(join(first.target, 'control.mjs'), 'utf8')).toBe('manual\n')
    const second = await fixture()
    await writeFile(join(second.target, 'extra.txt'), 'extra\n')
    expect(await syncCodexSkill({ targetRoot: second.target, sourceRoot: second.source })).toBe(
      false,
    )
  })

  it('macOS 保留原生 helper 和 config.json', async () => {
    const { source, target } = await fixture()
    const native = Buffer.from('native helper')
    await writeFile(join(target, 'coordinator/macos-process'), native, { mode: 0o700 })
    const manifestPath = join(target, '.opl-install.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.files['coordinator/macos-process'] = digest(native)
    await writeFile(manifestPath, JSON.stringify(manifest) + '\n')
    await writeFile(join(source, 'SKILL.md'), 'updated source\n')
    expect(
      await syncCodexSkill({ targetRoot: target, sourceRoot: source, platform: 'darwin' }),
    ).toBe(true)
    expect(await readFile(join(target, 'coordinator/macos-process'))).toEqual(native)
    expect(await readFile(join(target, 'config.json'), 'utf8')).toContain('ledger')
  })
})
