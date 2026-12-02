import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  binaryKind,
  findBinaryFiles,
  npmViewResult,
  validateManifest,
} from '../scripts/publish-npm-plugin.mjs'

test('npm preflight accepts the public plugin manifest and rejects native binaries', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'opl-publish-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'lib'), { recursive: true })
  await mkdir(join(root, 'skill'), { recursive: true })
  for (const file of ['lib/index.js', 'lib/client.js', 'skill/SKILL.md', 'cordis.patch.yml'])
    await writeFile(join(root, file), 'ok')
  await validateManifest(
    {
      name: '@one-person-lab/dsh-opl',
      version: '1.2.3',
      publishConfig: { access: 'public' },
      engines: { dsh: '>=0.2.3-alpha.3' },
    },
    root,
  )
  await writeFile(join(root, 'bad.node'), Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
  assert.equal((await findBinaryFiles(root)).length, 1)
})

test('npm preflight magic and idempotency classifiers are bounded', () => {
  assert.equal(binaryKind(Buffer.from('MZbinary')), 'PE/EXE')
  assert.equal(binaryKind(Buffer.from([0xcf, 0xfa, 0xed, 0xfe])), 'Mach-O')
  assert.equal(npmViewResult({ status: 0, stdout: '1.2.3\n' }, '1.2.3'), 'exists')
  assert.equal(npmViewResult({ status: 1, stderr: 'E404 Not Found' }, '1.2.3'), 'missing')
  assert.equal(npmViewResult({ status: 1, stderr: '401 Unauthorized' }, '1.2.3'), 'error')
})
